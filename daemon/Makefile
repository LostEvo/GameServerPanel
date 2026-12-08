# Im Docker-Container gehört das Repository oft einem anderen Nutzer; safe.directory erlaubt das Lesen.
# Ohne Git bleibt die Version "dev".
VERSION ?= $(shell git -c safe.directory='*' describe --tags --always --dirty 2>/dev/null | sed 's/^daemon-v//' | grep . || echo dev)
LDFLAGS := -s -w -X github.com/lostevo/gameserverpanel/daemon/internal/version.Version=$(VERSION)
GOARCH ?= amd64

.PHONY: build test integration lint contract

# Statisch gelinkte Binary für Linux, läuft ohne weitere Abhängigkeiten auf jeder Node.
build:
	CGO_ENABLED=0 GOOS=linux GOARCH=$(GOARCH) go build -trimpath -ldflags "$(LDFLAGS)" -o dist/gsp-daemon-linux-$(GOARCH) ./cmd/gsp-daemon

test:
	go test -race ./...

# Lebenszyklus mit echtem Docker (als root); baut das Test-Image lokal aus internal/docker/testimage.
integration:
	go test -tags integration -count=1 ./internal/docker/

lint:
	test -z "$$(gofmt -l .)" || (gofmt -l . && exit 1)
	go vet ./...

# Schreibt testdata/contract neu, wenn sich die API absichtlich ändert.
contract:
	go test ./internal/api/ -run Contract -update
