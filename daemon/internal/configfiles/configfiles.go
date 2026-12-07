// Package configfiles passt Konfigurationsdateien eines Servers vor dem Start an (Pterodactyl "config.files").
// Alle Zugriffe laufen über os.Root, damit Pfade und Symlinks nicht aus dem Server-Verzeichnis herausführen.
package configfiles

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"
)

// Replacement setzt den Wert eines Schlüssels (bzw. ersetzt bei Parser "file" Zeilen mit diesem Anfang).
type Replacement struct {
	Match string `json:"match"`
	Value string `json:"value"`
}

// File beschreibt eine anzupassende Datei relativ zum Server-Verzeichnis.
type File struct {
	Path    string        `json:"path"`
	Parser  string        `json:"parser"`
	Replace []Replacement `json:"replace"`
}

// Owner bekommt neu geschriebene Dateien, damit der Game-Server sie lesen und ändern kann.
type Owner struct {
	UID int
	GID int
}

// Apply passt alle Dateien an. resolve ersetzt Platzhalter in den Werten. Fehler einzelner Dateien
// werden gesammelt; die übrigen Dateien werden trotzdem bearbeitet.
func Apply(root *os.Root, files []File, resolve func(string) string, owner Owner) error {
	var errs []error
	for _, file := range files {
		if err := applyFile(root, file, resolve, owner); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", file.Path, err))
		}
	}
	return errors.Join(errs...)
}

func applyFile(root *os.Root, file File, resolve func(string) string, owner Owner) error {
	name, err := cleanPath(file.Path)
	if err != nil {
		return err
	}
	values := make([]Replacement, len(file.Replace))
	for i, replacement := range file.Replace {
		values[i] = Replacement{Match: replacement.Match, Value: resolve(replacement.Value)}
	}
	original, readErr := root.ReadFile(name)
	exists := readErr == nil
	if readErr != nil && !errors.Is(readErr, fs.ErrNotExist) {
		return readErr
	}
	var updated []byte
	switch file.Parser {
	case "file":
		if !exists {
			return nil
		}
		updated = applyLines(original, values)
	case "properties":
		updated = applyProperties(original, values)
	case "ini":
		updated = applyINI(original, values)
	case "json":
		updated, err = applyJSON(original, values)
	case "yaml", "yml":
		updated, err = applyYAML(original, values)
	case "xml":
		return errors.New("XML-Dateien werden noch nicht unterstützt")
	default:
		return fmt.Errorf("unbekannter Parser %q", file.Parser)
	}
	if err != nil {
		return err
	}
	if exists && bytes.Equal(original, updated) {
		return nil
	}
	return writeFile(root, name, updated, owner)
}

func cleanPath(name string) (string, error) {
	cleaned := path.Clean("/" + strings.ReplaceAll(name, "\\", "/"))
	if cleaned == "/" {
		return "", errors.New("Pfad fehlt")
	}
	return strings.TrimPrefix(cleaned, "/"), nil
}

func writeFile(root *os.Root, name string, data []byte, owner Owner) error {
	if dir := path.Dir(name); dir != "." {
		if err := root.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	mode := fs.FileMode(0o644)
	if info, err := root.Stat(name); err == nil {
		mode = info.Mode().Perm()
	}
	temp := name + ".gsp-tmp"
	if err := root.WriteFile(temp, data, mode); err != nil {
		return err
	}
	if err := root.Lchown(temp, owner.UID, owner.GID); err != nil && !errors.Is(err, fs.ErrPermission) {
		_ = root.Remove(temp)
		return err
	}
	if err := root.Rename(temp, name); err != nil {
		_ = root.Remove(temp)
		return err
	}
	return nil
}

func splitLines(data []byte) []string {
	if len(data) == 0 {
		return nil
	}
	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	return strings.Split(strings.TrimSuffix(text, "\n"), "\n")
}

func joinLines(lines []string) []byte {
	if len(lines) == 0 {
		return nil
	}
	return []byte(strings.Join(lines, "\n") + "\n")
}

// applyLines ersetzt jede Zeile, die mit Match beginnt, vollständig durch Value.
func applyLines(data []byte, values []Replacement) []byte {
	lines := splitLines(data)
	for i, line := range lines {
		for _, replacement := range values {
			if strings.HasPrefix(line, replacement.Match) {
				lines[i] = replacement.Value
				break
			}
		}
	}
	return joinLines(lines)
}

// propertyKey liefert den Schlüssel einer properties-Zeile ("key=value" oder "key: value").
func propertyKey(line string) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "!") {
		return "", false
	}
	index := strings.IndexAny(trimmed, "=:")
	if index < 0 {
		return trimmed, true
	}
	return strings.TrimSpace(trimmed[:index]), true
}

func applyProperties(data []byte, values []Replacement) []byte {
	lines := splitLines(data)
	for _, replacement := range values {
		found := false
		for i, line := range lines {
			if key, ok := propertyKey(line); ok && key == replacement.Match {
				lines[i] = replacement.Match + "=" + replacement.Value
				found = true
			}
		}
		if !found {
			lines = append(lines, replacement.Match+"="+replacement.Value)
		}
	}
	return joinLines(lines)
}

var iniSection = regexp.MustCompile(`^\s*\[([^\]]+)\]\s*$`)

// iniRange liefert den Zeilenbereich [start, end) eines Abschnitts; "" ist der Bereich vor dem ersten Abschnitt.
func iniRange(lines []string, section string) (start, end int, found bool) {
	if section == "" {
		for i, line := range lines {
			if iniSection.MatchString(line) {
				return 0, i, true
			}
		}
		return 0, len(lines), true
	}
	for i, line := range lines {
		match := iniSection.FindStringSubmatch(line)
		if match == nil || strings.TrimSpace(match[1]) != section {
			continue
		}
		end = len(lines)
		for j := i + 1; j < len(lines); j++ {
			if iniSection.MatchString(lines[j]) {
				end = j
				break
			}
		}
		return i + 1, end, true
	}
	return 0, 0, false
}

// applyINI setzt "abschnitt.schlüssel" im Abschnitt bzw. "schlüssel" vor dem ersten Abschnitt.
func applyINI(data []byte, values []Replacement) []byte {
	lines := splitLines(data)
	for _, replacement := range values {
		section, key := "", replacement.Match
		if index := strings.Index(replacement.Match, "."); index > 0 {
			section, key = replacement.Match[:index], replacement.Match[index+1:]
		}
		start, end, found := iniRange(lines, section)
		if !found {
			if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) != "" {
				lines = append(lines, "")
			}
			lines = append(lines, "["+section+"]", key+"="+replacement.Value)
			continue
		}
		replaced := false
		for i := start; i < end; i++ {
			trimmed := strings.TrimSpace(lines[i])
			if trimmed == "" || strings.HasPrefix(trimmed, ";") || strings.HasPrefix(trimmed, "#") {
				continue
			}
			index := strings.Index(trimmed, "=")
			if index < 0 || strings.TrimSpace(trimmed[:index]) != key {
				continue
			}
			separator := "="
			if strings.Contains(lines[i], " = ") {
				separator = " = "
			}
			lines[i] = key + separator + replacement.Value
			replaced = true
		}
		if replaced {
			continue
		}
		insert := end
		for insert > start && strings.TrimSpace(lines[insert-1]) == "" {
			insert--
		}
		lines = append(lines[:insert], append([]string{key + "=" + replacement.Value}, lines[insert:]...)...)
	}
	return joinLines(lines)
}

// segment ist ein Teil eines Pfads wie "listeners[0].host" oder "servers.*.address".
type segment struct {
	key      string
	index    int
	isIndex  bool
	wildcard bool
}

var indexPattern = regexp.MustCompile(`^(.*?)\[(\d+)\]$`)

func parsePath(match string) []segment {
	var segments []segment
	for _, part := range strings.Split(match, ".") {
		var indexes []int
		for {
			found := indexPattern.FindStringSubmatch(part)
			if found == nil {
				break
			}
			index, _ := strconv.Atoi(found[2])
			indexes = append([]int{index}, indexes...)
			part = found[1]
		}
		if part == "*" {
			segments = append(segments, segment{wildcard: true})
		} else if part != "" {
			segments = append(segments, segment{key: part})
		}
		for _, index := range indexes {
			segments = append(segments, segment{index: index, isIndex: true})
		}
	}
	return segments
}

var (
	integerPattern = regexp.MustCompile(`^-?(0|[1-9]\d{0,17})$`)
	floatPattern   = regexp.MustCompile(`^-?(0|[1-9]\d*)\.\d+$`)
)

// typedValue wandelt "true", "25565" oder "0.5" in Wahrheitswert bzw. Zahl um (wie Wings).
func typedValue(value string) any {
	switch {
	case value == "true":
		return true
	case value == "false":
		return false
	case integerPattern.MatchString(value):
		number, _ := strconv.ParseInt(value, 10, 64)
		return number
	case floatPattern.MatchString(value):
		number, _ := strconv.ParseFloat(value, 64)
		return number
	default:
		return value
	}
}

func applyJSON(data []byte, values []Replacement) ([]byte, error) {
	var document any = map[string]any{}
	if len(bytes.TrimSpace(data)) > 0 {
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.UseNumber()
		if err := decoder.Decode(&document); err != nil {
			return nil, fmt.Errorf("kein gültiges JSON: %w", err)
		}
	}
	for _, replacement := range values {
		document = setJSON(document, parsePath(replacement.Match), typedValue(replacement.Value))
	}
	out, err := json.MarshalIndent(document, "", "    ")
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

func setJSON(node any, segments []segment, value any) any {
	if len(segments) == 0 {
		return value
	}
	head, rest := segments[0], segments[1:]
	switch {
	case head.wildcard:
		switch typed := node.(type) {
		case map[string]any:
			for key, child := range typed {
				typed[key] = setJSON(child, rest, value)
			}
		case []any:
			for i, child := range typed {
				typed[i] = setJSON(child, rest, value)
			}
		}
		return node
	case head.isIndex:
		list, ok := node.([]any)
		if !ok || head.index >= len(list) {
			return node
		}
		list[head.index] = setJSON(list[head.index], rest, value)
		return list
	default:
		object, ok := node.(map[string]any)
		if !ok {
			object = map[string]any{}
		}
		object[head.key] = setJSON(object[head.key], rest, value)
		return object
	}
}

func applyYAML(data []byte, values []Replacement) ([]byte, error) {
	var document yaml.Node
	if len(bytes.TrimSpace(data)) > 0 {
		if err := yaml.Unmarshal(data, &document); err != nil {
			return nil, fmt.Errorf("kein gültiges YAML: %w", err)
		}
	}
	if document.Kind != yaml.DocumentNode || len(document.Content) == 0 {
		document = yaml.Node{Kind: yaml.DocumentNode, Content: []*yaml.Node{{Kind: yaml.MappingNode, Tag: "!!map"}}}
	}
	for _, replacement := range values {
		setYAML(document.Content[0], parsePath(replacement.Match), replacement.Value)
	}
	var out bytes.Buffer
	encoder := yaml.NewEncoder(&out)
	encoder.SetIndent(2)
	if err := encoder.Encode(&document); err != nil {
		return nil, err
	}
	if err := encoder.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func scalarNode(node *yaml.Node, value string) {
	typed := typedValue(value)
	node.Kind = yaml.ScalarNode
	node.Value = value
	node.Content = nil
	node.Style = 0
	switch typed.(type) {
	case bool:
		node.Tag = "!!bool"
	case int64:
		node.Tag = "!!int"
	case float64:
		node.Tag = "!!float"
	default:
		node.Tag = "!!str"
	}
}

func setYAML(node *yaml.Node, segments []segment, value string) {
	if len(segments) == 0 {
		scalarNode(node, value)
		return
	}
	head, rest := segments[0], segments[1:]
	switch {
	case head.wildcard:
		switch node.Kind {
		case yaml.MappingNode:
			for i := 1; i < len(node.Content); i += 2 {
				setYAML(node.Content[i], rest, value)
			}
		case yaml.SequenceNode:
			for _, child := range node.Content {
				setYAML(child, rest, value)
			}
		}
	case head.isIndex:
		if node.Kind == yaml.SequenceNode && head.index < len(node.Content) {
			setYAML(node.Content[head.index], rest, value)
		}
	default:
		if node.Kind != yaml.MappingNode {
			*node = yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		}
		for i := 0; i+1 < len(node.Content); i += 2 {
			if node.Content[i].Value == head.key {
				setYAML(node.Content[i+1], rest, value)
				return
			}
		}
		child := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		node.Content = append(node.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: head.key}, child)
		setYAML(child, rest, value)
	}
}
