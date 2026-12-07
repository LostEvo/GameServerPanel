package api

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

var fixedTime = time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

type fileFixture struct {
	*wsFixture
	volume  string
	handler http.Handler
	closer  *closeRecorder
}

type closeRecorder struct {
	calls []string
}

func (c *closeRecorder) Disconnect(serverUUID string, users []string) {
	c.calls = append(c.calls, serverUUID+":"+strings.Join(users, ","))
}

func newFileFixture(t *testing.T) *fileFixture {
	t.Helper()
	f := newWSFixture(t)
	f.server.uploads.dir = t.TempDir()
	closer := &closeRecorder{}
	f.server.opts.SFTP = closer
	instance, _ := f.manager.Get(serverUUID)
	if err := os.MkdirAll(instance.VolumePath(), 0o750); err != nil {
		t.Fatal(err)
	}
	return &fileFixture{wsFixture: f, volume: instance.VolumePath(), handler: f.server.Handler(), closer: closer}
}

func (f *fileFixture) write(t *testing.T, name, content string) {
	t.Helper()
	full := filepath.Join(f.volume, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(full, fixedTime, fixedTime); err != nil {
		t.Fatal(err)
	}
}

func (f *fileFixture) read(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(f.volume, filepath.FromSlash(name)))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// fileToken stellt ein Token für Uploads oder Downloads aus, wie das Panel es tut.
func (f *fileFixture) fileToken(t *testing.T, purpose, user, path string, permissions []string) string {
	t.Helper()
	head, _ := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": "k1"})
	now := time.Now()
	claims, _ := json.Marshal(token.Claims{
		Issuer: panelOrigin, Subject: user, Audience: testNodeUUID, ServerUUID: serverUUID,
		Permissions: permissions, ID: fmt.Sprintf("%s-%d", user, now.UnixNano()),
		IssuedAt: now.Unix(), ExpiresAt: now.Add(10 * time.Minute).Unix(), Purpose: purpose, Path: path,
	})
	input := base64.RawURLEncoding.EncodeToString(head) + "." + base64.RawURLEncoding.EncodeToString(claims)
	return input + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(f.key, []byte(input)))
}

func (f *fileFixture) browser(t *testing.T, method, target, bearer, origin string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, target, bytes.NewReader(body))
	if bearer != "" {
		request.Header.Set("Authorization", "Bearer "+bearer)
	}
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, request)
	return recorder
}

func decode[T any](t *testing.T, response *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
		t.Fatalf("Antwort %d %q: %v", response.Code, response.Body, err)
	}
	return value
}

func waitForJob(t *testing.T, f *fileFixture, id string) files.Job {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		list := decode[FileJobList](t, send(t, f.handler, http.MethodGet, "/api/servers/"+serverUUID+"/files/jobs", ""))
		for _, job := range list.Jobs {
			if job.ID == id && job.Status != files.JobRunning {
				return job
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("Auftrag endet nicht")
	return files.Job{}
}

func TestFileManagerEndpoints(t *testing.T) {
	f := newFileFixture(t)
	base := "/api/servers/" + serverUUID + "/files"
	f.write(t, "server.properties", "motd=Hallo\n")
	f.write(t, "world/level.dat", "level")
	f.write(t, "app.secret", "geheim")
	if err := os.Chtimes(filepath.Join(f.volume, "world"), fixedTime, fixedTime); err != nil {
		t.Fatal(err)
	}

	response := send(t, f.handler, http.MethodGet, base+"/list?path=/", "")
	if response.Code != http.StatusOK {
		t.Fatalf("Liste: %d %s", response.Code, response.Body)
	}
	compareContract(t, "file-list", response.Body.Bytes())
	expectError(t, send(t, f.handler, http.MethodGet, base+"/list?path=/fehlt", ""), http.StatusNotFound, "file_not_found")
	expectError(t, send(t, f.handler, http.MethodGet, base+"/list?path=/server.properties", ""), http.StatusBadRequest, "not_a_directory")

	response = send(t, f.handler, http.MethodGet, base+"/contents?path=/server.properties", "")
	if response.Code != http.StatusOK || response.Body.String() != "motd=Hallo\n" || response.Header().Get("X-File-Permissions") != "644" {
		t.Fatalf("Inhalt: %d %q %v", response.Code, response.Body, response.Header())
	}
	expectError(t, send(t, f.handler, http.MethodGet, base+"/contents?path=/app.secret", ""), http.StatusForbidden, "file_denied")

	response = send(t, f.handler, http.MethodPost, base+"/write?path=/config/new.cfg", "hostname neu\n")
	entry := decode[files.Entry](t, response)
	if response.Code != http.StatusOK || entry.Name != "new.cfg" || entry.Size != 13 || f.read(t, "config/new.cfg") != "hostname neu\n" {
		t.Fatalf("Schreiben: %d %s", response.Code, response.Body)
	}
	expectError(t, send(t, f.handler, http.MethodPost, base+"/write?path=/config/locked.cfg", "x"), http.StatusForbidden, "file_denied")
	expectError(t, send(t, f.handler, http.MethodPost, base+"/write?path=/big.txt", strings.Repeat("a", files.EditorMaxBytes+1)), http.StatusRequestEntityTooLarge, "file_too_large")

	response = send(t, f.handler, http.MethodPost, base+"/create-folder", `{"path":"/plugins/config"}`)
	if response.Code != http.StatusCreated || decode[files.Entry](t, response).Type != "directory" {
		t.Fatalf("Ordner: %d %s", response.Code, response.Body)
	}
	expectError(t, send(t, f.handler, http.MethodPost, base+"/create-folder", `{"path":"/plugins/config"}`), http.StatusConflict, "file_exists")

	response = send(t, f.handler, http.MethodPost, base+"/copy", `{"from":"/world","to":"/world-backup"}`)
	if response.Code != http.StatusCreated || f.read(t, "world-backup/level.dat") != "level" {
		t.Fatalf("Kopieren: %d %s", response.Code, response.Body)
	}

	response = send(t, f.handler, http.MethodPost, base+"/rename",
		`{"items":[{"from":"/world-backup","to":"/archiv/world"},{"from":"/fehlt","to":"/x"},{"from":"/app.secret","to":"/frei.txt"}]}`)
	batch := decode[FileBatchResponse](t, response)
	if response.Code != http.StatusOK || len(batch.Results) != 3 || batch.Results[0].Error != nil ||
		batch.Results[1].Error.Error != "file_not_found" || batch.Results[2].Error.Error != "file_denied" {
		t.Fatalf("Umbenennen: %d %s", response.Code, response.Body)
	}
	compareContract(t, "file-batch", response.Body.Bytes())

	response = send(t, f.handler, http.MethodPost, base+"/chmod", `{"items":[{"path":"/server.properties","mode":"600"},{"path":"/server.properties","mode":"4755"}]}`)
	batch = decode[FileBatchResponse](t, response)
	if batch.Results[0].Error != nil || batch.Results[1].Error == nil || batch.Results[1].Error.Error != "invalid_mode" {
		t.Fatalf("chmod: %s", response.Body)
	}
	if info, _ := os.Stat(filepath.Join(f.volume, "server.properties")); info.Mode().Perm() != 0o600 {
		t.Fatalf("Rechte %v", info.Mode().Perm())
	}

	response = send(t, f.handler, http.MethodPost, base+"/compress", `{"root":"/","files":["world","server.properties"],"format":"zip"}`)
	if response.Code != http.StatusAccepted {
		t.Fatalf("Packen: %d %s", response.Code, response.Body)
	}
	job := waitForJob(t, f, decode[files.Job](t, response).ID)
	if job.Status != files.JobCompleted || !strings.HasSuffix(job.Target, ".zip") {
		t.Fatalf("Packen: %+v", job)
	}
	response = send(t, f.handler, http.MethodPost, base+"/decompress", fmt.Sprintf(`{"path":%q,"destination":"/restore"}`, job.Target))
	if response.Code != http.StatusAccepted {
		t.Fatalf("Entpacken: %d %s", response.Code, response.Body)
	}
	if done := waitForJob(t, f, decode[files.Job](t, response).ID); done.Status != files.JobCompleted || f.read(t, "restore/world/level.dat") != "level" {
		t.Fatalf("Entpacken: %+v", done)
	}
	expectError(t, send(t, f.handler, http.MethodPost, base+"/decompress", `{"path":"/fehlt.zip","destination":"/"}`), http.StatusNotFound, "file_not_found")
	expectError(t, send(t, f.handler, http.MethodPost, base+"/pull", `{"url":"file:///etc/passwd","directory":"/"}`), http.StatusBadRequest, "invalid_url")
	expectError(t, send(t, f.handler, http.MethodPost, base+"/compress", `{"root":"/","files":[],"format":"zip"}`), http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, f.handler, http.MethodDelete, base+"/jobs/fehlt", ""), http.StatusNotFound, "job_not_found")

	response = send(t, f.handler, http.MethodPost, base+"/delete", `{"paths":["/restore","/","/fehlt"]}`)
	batch = decode[FileBatchResponse](t, response)
	if batch.Results[0].Error != nil || batch.Results[1].Error.Error != "root_protected" || batch.Results[2].Error.Error != "file_not_found" {
		t.Fatalf("Löschen: %s", response.Body)
	}
	if _, err := os.Stat(filepath.Join(f.volume, "restore")); !os.IsNotExist(err) {
		t.Fatal("Ordner nicht gelöscht")
	}
	if response := do(t, f.handler, http.MethodGet, base+"/list?path=/", ""); response.Code != http.StatusUnauthorized {
		t.Fatalf("ohne Node-Token: %d", response.Code)
	}

	// Gesperrte Server: kein Zugriff; Sperre trennt SFTP.
	config := strings.Replace(serverConfig(t), `"suspended": false`, `"suspended": true`, 1)
	if response := send(t, f.handler, http.MethodPut, "/api/servers/"+serverUUID, config); response.Code != http.StatusOK {
		t.Fatalf("Sperre: %d %s", response.Code, response.Body)
	}
	instance, _ := f.manager.Get(serverUUID)
	for deadline := time.Now().Add(5 * time.Second); !instance.Snapshot().Suspended && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
	expectError(t, send(t, f.handler, http.MethodGet, base+"/list?path=/", ""), http.StatusConflict, "server_suspended")
	if len(f.closer.calls) != 1 || f.closer.calls[0] != serverUUID+":" {
		t.Fatalf("SFTP nicht getrennt: %v", f.closer.calls)
	}
}

// TestFileContracts schreibt Aufträge und Upload-Zustände mit festen Werten für contract.test.ts.
func TestFileContracts(t *testing.T) {
	finished := fixedTime.Add(3 * time.Second)
	code, message := "disk_exceeded", "Der Speicherplatz des Servers reicht nicht aus."
	jobs, _ := json.Marshal(FileJobList{Jobs: []files.Job{
		{ID: "4f1c0a9e2b7d4c3a8e6f1b2c", Kind: files.JobCompress, Status: files.JobRunning, Source: "/", Done: 1024, Total: 4096, StartedAt: fixedTime},
		{ID: "9a8b7c6d5e4f3a2b1c0d9e8f", Kind: files.JobDecompress, Status: files.JobCompleted, Source: "/backup.zip", Target: "/restore", Done: 2048, Total: 2048, Skipped: 2, StartedAt: fixedTime, FinishedAt: &finished},
		{ID: "0a1b2c3d4e5f6a7b8c9d0e1f", Kind: files.JobPull, Status: files.JobFailed, Source: "https://example.com/map.zip", Target: "/", ErrorCode: &code, Error: &message, StartedAt: fixedTime, FinishedAt: &finished},
	}})
	compareContract(t, "file-jobs", jobs)
	entry := files.Entry{Name: "map.bsp", Type: "file", Size: 4096, Mode: "-rw-r--r--", Permissions: "644", ModifiedAt: fixedTime}
	states, _ := json.Marshal([]UploadState{
		{ID: "e3b0c44298fc1c149afbf4c8996fb924", Path: "/maps/map.bsp", Size: 4096, Offset: 0, ChunkSize: UploadChunkBytes},
		{ID: "e3b0c44298fc1c149afbf4c8996fb924", Path: "/maps/map.bsp", Size: 4096, Offset: 4096, ChunkSize: UploadChunkBytes, Complete: true, Entry: &entry},
	})
	compareContract(t, "upload-states", states)
}

func TestUploadsAndDownloads(t *testing.T) {
	f := newFileFixture(t)
	base := "/api/servers/" + serverUUID
	upload := f.fileToken(t, token.PurposeUpload, "user1", "/maps", []string{"file.read", "file.create"})

	// Vorabanfrage des Browsers (CORS) nur vom Panel
	response := f.browser(t, http.MethodOptions, base+"/uploads", "", panelOrigin, nil)
	if response.Code != http.StatusNoContent || response.Header().Get("Access-Control-Allow-Origin") != panelOrigin {
		t.Fatalf("Preflight: %d %v", response.Code, response.Header())
	}
	expectError(t, f.browser(t, http.MethodOptions, base+"/uploads", "", "https://evil.example", nil), http.StatusForbidden, "origin_not_allowed")
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", upload, "https://evil.example", []byte(`{"name":"a","size":1}`)), http.StatusForbidden, "origin_not_allowed")

	// Falscher Zweck, fehlendes Recht, Pfad außerhalb des Ordners
	console := f.fileToken(t, token.PurposeConsole, "user1", "/maps", []string{"file.create"})
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", console, panelOrigin, []byte(`{"name":"a","size":1}`)), http.StatusUnauthorized, "token_invalid")
	readOnly := f.fileToken(t, token.PurposeUpload, "user1", "/maps", []string{"file.read"})
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", readOnly, panelOrigin, []byte(`{"name":"a","size":1}`)), http.StatusForbidden, "permission_denied")
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"../escape.txt","size":1}`)), http.StatusBadRequest, "invalid_path")
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"x.secret","size":1}`)), http.StatusForbidden, "file_denied")
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"big","size":99999999999}`)), http.StatusRequestEntityTooLarge, "upload_too_large")

	// Upload in zwei Teilen mit Fortsetzen nach einem falschen Offset
	content := bytes.Repeat([]byte("0123456789"), (UploadChunkBytes/10)+5)
	response = f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(fmt.Sprintf(`{"name":"sub/map.bsp","size":%d}`, len(content))))
	state := decode[UploadState](t, response)
	if response.Code != http.StatusCreated || state.Path != "/maps/sub/map.bsp" || state.Offset != 0 || state.ChunkSize != UploadChunkBytes {
		t.Fatalf("Upload anlegen: %d %s", response.Code, response.Body)
	}
	chunk := base + "/uploads/" + state.ID
	expectError(t, f.browser(t, http.MethodPut, chunk+"?offset=0", upload, panelOrigin, content), http.StatusRequestEntityTooLarge, "chunk_too_large")
	response = f.browser(t, http.MethodPut, chunk+"?offset=0", upload, panelOrigin, content[:UploadChunkBytes])
	if state = decode[UploadState](t, response); response.Code != http.StatusOK || state.Offset != UploadChunkBytes || state.Complete {
		t.Fatalf("erstes Teil: %d %s", response.Code, response.Body)
	}
	response = f.browser(t, http.MethodPut, chunk+"?offset=0", upload, panelOrigin, content[:10])
	if response.Code != http.StatusConflict || decode[UploadState](t, response).Offset != UploadChunkBytes {
		t.Fatalf("falscher Offset: %d %s", response.Code, response.Body)
	}
	// Ein erneuertes Token desselben Nutzers setzt fort; ein fremder Nutzer sieht den Upload nicht.
	renewed := f.fileToken(t, token.PurposeUpload, "user1", "/maps", []string{"file.read", "file.create"})
	other := f.fileToken(t, token.PurposeUpload, "user2", "/maps", []string{"file.read", "file.create"})
	expectError(t, f.browser(t, http.MethodGet, chunk, other, panelOrigin, nil), http.StatusNotFound, "upload_not_found")
	if response := f.browser(t, http.MethodGet, chunk, renewed, panelOrigin, nil); decode[UploadState](t, response).Offset != UploadChunkBytes {
		t.Fatalf("Status: %s", response.Body)
	}
	response = f.browser(t, http.MethodPut, fmt.Sprintf("%s?offset=%d", chunk, UploadChunkBytes), renewed, panelOrigin, content[UploadChunkBytes:])
	state = decode[UploadState](t, response)
	if response.Code != http.StatusOK || !state.Complete || state.Entry == nil || state.Entry.Size != int64(len(content)) {
		t.Fatalf("letztes Teil: %d %s", response.Code, response.Body)
	}
	if f.read(t, "maps/sub/map.bsp") != string(content) {
		t.Fatal("Inhalt falsch")
	}
	expectError(t, f.browser(t, http.MethodGet, chunk, renewed, panelOrigin, nil), http.StatusNotFound, "upload_not_found")
	if leftovers, _ := os.ReadDir(f.server.uploads.dir); len(leftovers) != 0 {
		t.Fatalf("Reste im Upload-Verzeichnis: %d", len(leftovers))
	}

	// Ersetzen braucht file.update; leere Dateien sind sofort fertig.
	expectError(t, f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"sub/map.bsp","size":3}`)), http.StatusForbidden, "permission_denied")
	response = f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"leer.txt","size":0}`))
	if response.Code != http.StatusOK || !decode[UploadState](t, response).Complete {
		t.Fatalf("leere Datei: %d %s", response.Code, response.Body)
	}

	// Abbrechen und Entzug verwerfen unfertige Uploads.
	response = f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"abbruch.bin","size":100}`))
	state = decode[UploadState](t, response)
	if response := f.browser(t, http.MethodDelete, base+"/uploads/"+state.ID, upload, panelOrigin, nil); response.Code != http.StatusNoContent {
		t.Fatalf("Abbrechen: %d", response.Code)
	}
	response = f.browser(t, http.MethodPost, base+"/uploads", upload, panelOrigin, []byte(`{"name":"entzug.bin","size":100}`))
	state = decode[UploadState](t, response)
	if response := send(t, f.handler, http.MethodPost, base+"/ws/revoke", `{"users":["user1"]}`); response.Code != http.StatusNoContent {
		t.Fatalf("Entzug: %d", response.Code)
	}
	if len(f.closer.calls) != 1 || f.closer.calls[0] != serverUUID+":user1" {
		t.Fatalf("SFTP nicht getrennt: %v", f.closer.calls)
	}
	if response := f.browser(t, http.MethodGet, base+"/uploads/"+state.ID, renewed, panelOrigin, nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("Upload nach Entzug: %d %s", response.Code, response.Body)
	}

	uploads := 0
	for _, entry := range f.activity.all() {
		if entry.Event == "server:file.upload" {
			uploads++
		}
	}
	if uploads != 2 {
		t.Fatalf("Aktivitäten: %+v", f.activity.all())
	}

	// Download: Einmal-Token, nur mit Leserecht, Dateien mit Sperre nie.
	f.write(t, "server.properties", "motd=Hallo\n")
	download := f.fileToken(t, token.PurposeDownload, "user3", "/server.properties", []string{"file.read", "file.read-content"})
	response = f.browser(t, http.MethodGet, base+"/download?token="+download, "", "", nil)
	if response.Code != http.StatusOK || response.Body.String() != "motd=Hallo\n" ||
		response.Header().Get("Content-Disposition") != `attachment; filename=server.properties` {
		t.Fatalf("Download: %d %v %q", response.Code, response.Header(), response.Body)
	}
	expectError(t, f.browser(t, http.MethodGet, base+"/download?token="+download, "", "", nil), http.StatusUnauthorized, "token_invalid")
	noRead := f.fileToken(t, token.PurposeDownload, "user3", "/server.properties", []string{"file.read"})
	expectError(t, f.browser(t, http.MethodGet, base+"/download?token="+noRead, "", "", nil), http.StatusForbidden, "permission_denied")
	f.write(t, "app.secret", "geheim")
	denied := f.fileToken(t, token.PurposeDownload, "user3", "/app.secret", []string{"file.read-content"})
	expectError(t, f.browser(t, http.MethodGet, base+"/download?token="+denied, "", "", nil), http.StatusForbidden, "file_denied")
	wrongPurpose := f.fileToken(t, token.PurposeUpload, "user3", "/server.properties", []string{"file.read-content"})
	expectError(t, f.browser(t, http.MethodGet, base+"/download?token="+wrongPurpose, "", "", nil), http.StatusUnauthorized, "token_invalid")

	// Löschen des Servers trennt SFTP.
	if response := send(t, f.handler, http.MethodDelete, base, ""); response.Code != http.StatusNoContent {
		t.Fatalf("Löschen: %d", response.Code)
	}
	if last := f.closer.calls[len(f.closer.calls)-1]; last != serverUUID+":" {
		t.Fatalf("SFTP beim Löschen nicht getrennt: %v", f.closer.calls)
	}
}
