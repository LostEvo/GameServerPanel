package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/selfupdate"
)

type fakeUpdates struct {
	started []selfupdate.Manifest
	err     error
	status  selfupdate.Status
}

func (f *fakeUpdates) Available() bool           { return true }
func (f *fakeUpdates) Status() selfupdate.Status { return f.status }
func (f *fakeUpdates) Start(m selfupdate.Manifest) (selfupdate.Status, error) {
	if f.err != nil {
		return selfupdate.Status{}, f.err
	}
	f.started = append(f.started, m)
	f.status = selfupdate.Status{State: selfupdate.StateDownloading, Version: m.Version, Message: "Lade die neue Version vom Panel …", At: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)}
	return f.status, nil
}

const manifestJSON = `{"version":"0.3.0","binaries":{"linux-amd64":{"name":"gsp-daemon-linux-amd64","sha256":"` +
	"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" + `","size":20971520}}}`

func postUpdate(t *testing.T, handler http.Handler, body string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/api/update", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer "+testToken)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func TestUpdateEndpoints(t *testing.T) {
	updates := &fakeUpdates{status: selfupdate.Status{State: selfupdate.StateIdle}}
	s := testServer(t, fakeDocker{})
	s.opts.Updates = updates
	handler := s.Handler()

	if response := do(t, handler, http.MethodGet, "/api/update", ""); response.Code != http.StatusUnauthorized {
		t.Errorf("ohne Token: %d", response.Code)
	}
	response := postUpdate(t, handler, manifestJSON)
	if response.Code != http.StatusAccepted || len(updates.started) != 1 || updates.started[0].Version != "0.3.0" {
		t.Fatalf("Start: %d %s", response.Code, response.Body)
	}
	var info UpdateInfo
	if err := json.Unmarshal(response.Body.Bytes(), &info); err != nil || info.Status.State != selfupdate.StateDownloading {
		t.Errorf("Antwort: %s", response.Body)
	}
	info.Platform = "linux-amd64"
	body, _ := json.Marshal(info)
	compareContract(t, "update-info", body)

	updates.err = selfupdate.ErrBusy
	if response := postUpdate(t, handler, manifestJSON); response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "update_running") {
		t.Errorf("laufendes Update: %d %s", response.Code, response.Body)
	}
	if response := postUpdate(t, handler, `{"version":"1","extra":true}`); response.Code != http.StatusBadRequest {
		t.Errorf("unbekanntes Feld: %d", response.Code)
	}

	// Ohne Update-Dienst
	s = testServer(t, fakeDocker{})
	if response := do(t, s.Handler(), http.MethodGet, "/api/update", testToken); response.Code != http.StatusNotFound {
		t.Errorf("ohne Dienst: %d", response.Code)
	}
}
