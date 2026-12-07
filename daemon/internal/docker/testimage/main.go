// Command testimage ist das Programm im Test-Image für Integrationstests mit echtem Docker.
//
// Als Server (Standard) verhält es sich wie ein Game-Server hinter einem Yolks-Entrypoint: es gibt den
// Startbefehl aus STARTUP mit eingesetzten Variablen aus, meldet "Done" und reagiert auf Eingaben
// ("stop" beendet mit 0, "crash" mit 1, sonst Echo). Mit einem Skriptpfad als Argument spielt es den
// Install-Container: es führt Zeilen der Form "write <datei> <text>", "echo <text>" und "exit <code>" aus.
package main

import (
	"bufio"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
)

var placeholder = regexp.MustCompile(`\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}`)

func main() {
	if len(os.Args) > 1 {
		os.Exit(install(os.Args[1]))
	}
	os.Exit(serve())
}

func serve() int {
	if err := os.Chdir("/home/container"); err != nil {
		fmt.Println("kein /home/container:", err)
		return 2
	}
	startup := placeholder.ReplaceAllStringFunc(os.Getenv("STARTUP"), func(match string) string {
		return os.Getenv(match[2 : len(match)-2])
	})
	fmt.Printf("container@gsp~ %s\n", startup)
	if data, err := os.ReadFile("server.properties"); err == nil {
		fmt.Printf("server.properties: %s\n", strings.ReplaceAll(strings.TrimSpace(string(data)), "\n", ", "))
	}
	fmt.Printf("Starting test server on %s:%s as uid %d\n", os.Getenv("SERVER_IP"), os.Getenv("SERVER_PORT"), os.Getuid())
	fmt.Println(`Done (0.1s)! For help, type "help"`)

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	lines := make(chan string)
	go func() {
		scanner := bufio.NewScanner(os.Stdin)
		for scanner.Scan() {
			lines <- strings.TrimSpace(scanner.Text())
		}
		close(lines)
	}()
	for {
		select {
		case sig := <-signals:
			fmt.Printf("Signal %v, beende\n", sig)
			return 0
		case line, ok := <-lines:
			if !ok {
				select {}
			}
			switch line {
			case "stop":
				fmt.Println("Stopping server")
				return 0
			case "crash":
				fmt.Println("Absturz simuliert")
				return 1
			case "ignore-stop":
				signal.Ignore(syscall.SIGINT, syscall.SIGTERM)
				fmt.Println("Ignoriere Signale")
			default:
				fmt.Printf("> %s\n", line)
			}
		}
	}
}

func install(script string) int {
	data, err := os.ReadFile(script)
	if err != nil {
		fmt.Println("Skript nicht lesbar:", err)
		return 2
	}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.SplitN(strings.TrimSpace(line), " ", 3)
		switch fields[0] {
		case "echo":
			fmt.Println(strings.Join(fields[1:], " "))
		case "write":
			if len(fields) < 3 {
				continue
			}
			path := filepath.Join("/mnt/server", filepath.Clean("/"+fields[1]))
			if err := os.WriteFile(path, []byte(os.ExpandEnv(fields[2])+"\n"), 0o644); err != nil {
				fmt.Println("Schreiben fehlgeschlagen:", err)
				return 1
			}
			fmt.Println("geschrieben:", fields[1])
		case "exit":
			if len(fields) > 1 {
				code, _ := strconv.Atoi(fields[1])
				return code
			}
		}
	}
	return 0
}
