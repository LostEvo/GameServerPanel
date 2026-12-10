package gitsync

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const (
	shaMain = "1111111111111111111111111111111111111111"
	shaDev  = "2222222222222222222222222222222222222222"
	shaTag  = "3333333333333333333333333333333333333333"
	shaPeel = "4444444444444444444444444444444444444444"
)

func pkt(line string) string { return fmt.Sprintf("%04x%s", len(line)+4, line) }

// fakeGitHub spielt info/refs und die Tarball-API; private Repos verlangen den Token "geheim".
func fakeGitHub(t *testing.T) (*Client, *[]string) {
	t.Helper()
	var seen []string
	refs := pkt("# service=git-upload-pack\n") + "0000" +
		pkt(shaMain+" HEAD\x00multi_ack symref=HEAD:refs/heads/main agent=git/github\n") +
		pkt(shaDev+" refs/heads/dev\n") +
		pkt(shaMain+" refs/heads/main\n") +
		pkt(shaTag+" refs/tags/v1\n") +
		pkt(shaPeel+" refs/tags/v1^{}\n") + "0000"
	mux := http.NewServeMux()
	authorized := func(r *http.Request, header string) bool {
		return !strings.HasPrefix(r.URL.Path, "/acme/private") && !strings.HasPrefix(r.URL.Path, "/repos/acme/private") ||
			r.Header.Get("Authorization") == header
	}
	mux.HandleFunc("GET /{owner}/{repo}/info/refs", func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.String())
		if r.URL.Query().Get("service") != "git-upload-pack" || !strings.HasSuffix(r.PathValue("repo"), ".git") {
			http.NotFound(w, r)
			return
		}
		if r.PathValue("repo") == "missing.git" || !authorized(r, "Basic eC1hY2Nlc3MtdG9rZW46Z2VoZWlt") {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = io.WriteString(w, refs)
	})
	mux.HandleFunc("GET /repos/{owner}/{repo}/tarball/{sha}", func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.String())
		if !authorized(r, "Bearer geheim") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.PathValue("repo") == "huge" {
			_, _ = io.WriteString(w, strings.Repeat("x", 2000))
			return
		}
		_, _ = io.WriteString(w, "tar:"+r.PathValue("sha"))
	})
	mux.HandleFunc("GET /repos/{owner}/{repo}/git/trees/{sha}", func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.String())
		if !authorized(r, "Bearer geheim") || r.URL.Query().Get("recursive") != "1" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = fmt.Fprintf(w, `{"sha":%q,"truncated":%t,"tree":[
			{"path":"README.md","mode":"100644","type":"blob","size":100},
			{"path":"lua","mode":"040000","type":"tree"},
			{"path":"lua/init.lua","mode":"100644","type":"blob","size":2000},
			{"path":"lua/run.sh","mode":"100755","type":"blob","size":30},
			{"path":"lua/link","mode":"120000","type":"blob","size":8},
			{"path":"luaextra/x.lua","mode":"100644","type":"blob","size":5},
			{"path":"vendor/lib","mode":"160000","type":"commit"}]}`, r.PathValue("sha"), r.PathValue("repo") == "big")
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	client := New("gsp-test")
	client.WebBase = server.URL
	client.APIBase = server.URL
	client.MaxArchiveBytes = 1000
	return client, &seen
}

func repo(repository, branch, token string) Repo {
	return Repo{ID: "r1", Repository: repository, Branch: branch, Path: "addons/x", Token: token}
}

func TestResolveBranchesTagsAndDefault(t *testing.T) {
	client, _ := fakeGitHub(t)
	ctx := context.Background()
	for branch, want := range map[string]string{"": shaMain, "dev": shaDev, "main": shaMain, "v1": shaPeel} {
		got, err := client.Resolve(ctx, repo("acme/addon", branch, ""))
		if err != nil || got != want {
			t.Errorf("Branch %q: %s, %v; erwartet %s", branch, got, err, want)
		}
	}
	if _, err := client.Resolve(ctx, repo("acme/addon", "fehlt", "")); !errors.Is(err, ErrBranchNotFound) {
		t.Errorf("fehlender Branch: %v", err)
	}
	if _, err := client.Resolve(ctx, repo("acme/missing", "", "")); !errors.Is(err, ErrNoAccess) {
		t.Errorf("fehlendes Repo: %v", err)
	}
}

func TestPrivateReposNeedToken(t *testing.T) {
	client, _ := fakeGitHub(t)
	ctx := context.Background()
	if _, err := client.Resolve(ctx, repo("acme/private", "", "")); !errors.Is(err, ErrNoAccess) {
		t.Errorf("ohne Token: %v", err)
	}
	if _, err := client.Resolve(ctx, repo("acme/private", "", "falsch")); !errors.Is(err, ErrNoAccess) {
		t.Errorf("falscher Token: %v", err)
	}
	sha, err := client.Resolve(ctx, repo("acme/private", "", "geheim"))
	if err != nil || sha != shaMain {
		t.Fatalf("mit Token: %s %v", sha, err)
	}
	body, err := client.Download(ctx, repo("acme/private", "", "geheim"), sha)
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	// Kurze Antworten haben eine Content-Length; der Daemon zeigt damit Prozent an
	if sized, ok := body.(Sized); !ok || sized.Size() != int64(len("tar:"+shaMain)) {
		t.Errorf("Größe fehlt: %v", ok)
	}
	data, _ := io.ReadAll(body)
	if string(data) != "tar:"+shaMain {
		t.Errorf("Inhalt %q", data)
	}
	if _, err := client.Download(ctx, repo("acme/private", "", ""), sha); !errors.Is(err, ErrNoAccess) {
		t.Errorf("Download ohne Token: %v", err)
	}
}

func TestDownloadLimitAndValidation(t *testing.T) {
	client, seen := fakeGitHub(t)
	ctx := context.Background()
	// Mit Content-Length scheitert schon der Download, sonst das Lesen
	body, err := client.Download(ctx, repo("acme/huge", "", ""), shaMain)
	if err == nil {
		_, err = io.ReadAll(body)
		body.Close()
	}
	if !errors.Is(err, ErrTooLarge) {
		t.Errorf("Limit: %v", err)
	}
	reader := &limitedBody{reader: strings.NewReader(strings.Repeat("x", 20)), closer: io.NopCloser(nil), limit: 10}
	if _, err := io.ReadAll(reader); !errors.Is(err, ErrTooLarge) {
		t.Errorf("Limit beim Lesen: %v", err)
	}

	count := len(*seen)
	for _, invalid := range []Repo{
		repo("acme", "", ""),
		repo("acme/x/../y", "", ""),
		repo("acme/x.git", "", ""),
		repo("acme/x", "../main", ""),
		{ID: "r1", Repository: "acme/x", Path: "/"},
		{ID: "r1", Repository: "acme/x", Path: "a", Token: "zwei teile"},
		{ID: "r1", Repository: "acme/x", Path: "a", Source: "/abs"},
		{ID: "r1", Repository: "acme/x", Path: "a", Source: "a/../b"},
		{ID: "r1", Repository: "acme/x", Path: "a", Source: "a//b"},
		{ID: "r1", Repository: "acme/x", Path: "a", Source: "a\\b"},
	} {
		if _, err := client.Resolve(ctx, invalid); err == nil {
			t.Errorf("%+v angenommen", invalid)
		}
	}
	if _, err := client.Download(ctx, repo("acme/x", "", ""), "main"); err == nil {
		t.Error("Download ohne Commit-Hash angenommen")
	}
	if len(*seen) != count {
		t.Errorf("ungültige Eingaben erreichten GitHub: %v", (*seen)[count:])
	}
}

func TestTreeSizeCountsFilesInSource(t *testing.T) {
	client, _ := fakeGitHub(t)
	ctx := context.Background()
	whole, err := client.TreeSize(ctx, repo("acme/addon", "", ""), shaMain)
	if err != nil || whole != (TreeSize{Files: 4, Bytes: 2135}) {
		t.Fatalf("ganzes Repo: %+v %v", whole, err)
	}
	sub := repo("acme/addon", "", "")
	sub.Source = "lua"
	part, err := client.TreeSize(ctx, sub, shaMain)
	if err != nil || part != (TreeSize{Files: 2, Bytes: 2030}) {
		t.Fatalf("Unterordner: %+v %v", part, err)
	}
	if _, err := client.TreeSize(ctx, repo("acme/big", "", ""), shaMain); !errors.Is(err, ErrTreeTruncated) {
		t.Fatalf("unvollständig: %v", err)
	}
	if _, err := client.TreeSize(ctx, repo("acme/private", "", ""), shaMain); err == nil {
		t.Fatal("privat ohne Token")
	}
	if size, err := client.TreeSize(ctx, repo("acme/private", "", "geheim"), shaMain); err != nil || size.Files != 4 {
		t.Fatalf("privat mit Token: %+v %v", size, err)
	}
}
