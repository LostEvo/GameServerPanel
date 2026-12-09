package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

const (
	// maxFileRequestBytes begrenzt JSON-Anfragen des Dateimanagers.
	maxFileRequestBytes = 256 << 10
	// maxBatchItems: so viele Einträge verarbeitet eine Sammelanfrage höchstens.
	maxBatchItems = 500
)

// FileResult ist das Ergebnis für einen Eintrag einer Sammelanfrage; Error fehlt bei Erfolg.
type FileResult struct {
	Path  string     `json:"path"`
	Error *errorBody `json:"error"`
}

// FileBatchResponse ist die Antwort auf Umbenennen, Löschen und Rechte ändern (daemonFileBatchSchema).
type FileBatchResponse struct {
	Results []FileResult `json:"results"`
}

// FileJobList ist die Antwort von GET /files/jobs (daemonFileJobListSchema).
type FileJobList struct {
	Jobs []files.Job `json:"jobs"`
}

func fileErrorBody(err error) (int, errorBody) {
	var fileErr *files.Error
	var serverErr *server.Error
	switch {
	case errors.As(err, &fileErr):
		return fileErr.Status, errorBody{Error: fileErr.Code, Message: fileErr.Message}
	case errors.As(err, &serverErr):
		return serverErr.Status, errorBody{Error: serverErr.Code, Message: serverErr.Message}
	case errors.Is(err, context.Canceled):
		return 499, errorBody{Error: "canceled", Message: "Abgebrochen."}
	}
	return http.StatusInternalServerError, errorBody{Error: "internal", Message: "Dateioperation fehlgeschlagen."}
}

func (s *Server) writeFileError(w http.ResponseWriter, err error) {
	status, body := fileErrorBody(err)
	if status == http.StatusInternalServerError {
		s.opts.Logger.Error("Dateioperation fehlgeschlagen", "error", err)
	}
	writeJSON(w, status, body)
}

func (s *Server) batchResult(path string, err error) FileResult {
	if err == nil {
		return FileResult{Path: path}
	}
	status, body := fileErrorBody(err)
	if status == http.StatusInternalServerError {
		s.opts.Logger.Error("Dateioperation fehlgeschlagen", "path", path, "error", err)
	}
	return FileResult{Path: path, Error: &body}
}

// fileServer sucht den Server und prüft, ob seine Dateien gerade zugänglich sind: gesperrte Server
// gar nicht, während der Installation nur lesend.
func (s *Server) fileServer(w http.ResponseWriter, r *http.Request, write bool) (*server.Server, bool) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return nil, false
	}
	snapshot := instance.Snapshot()
	switch {
	case snapshot.Suspended:
		s.writeServerError(w, server.ErrSuspended)
		return nil, false
	case instance.Importing():
		s.writeServerError(w, server.ErrImporting)
		return nil, false
	case snapshot.Restoring:
		s.writeServerError(w, server.ErrRestoring)
		return nil, false
	case snapshot.Transferring:
		s.writeServerError(w, server.ErrTransferring)
		return nil, false
	case write && snapshot.Installing:
		s.writeServerError(w, server.ErrInstalling)
		return nil, false
	}
	return instance, true
}

func (s *Server) handleListFiles(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, false)
	if !ok {
		return
	}
	listing, err := instance.Files().List(r.URL.Query().Get("path"))
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, listing)
}

func (s *Server) handleFileContents(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, false)
	if !ok {
		return
	}
	data, entry, err := instance.Files().ReadContent(r.URL.Query().Get("path"))
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	header := w.Header()
	header.Set("Content-Type", "text/plain; charset=utf-8")
	header.Set("Content-Length", strconv.Itoa(len(data)))
	header.Set("X-File-Modified", entry.ModifiedAt.Format("2006-01-02T15:04:05Z07:00"))
	header.Set("X-File-Permissions", entry.Permissions)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) handleWriteFile(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	if r.ContentLength > files.EditorMaxBytes {
		s.writeFileError(w, files.ErrTooLarge)
		return
	}
	body := http.MaxBytesReader(w, r.Body, files.EditorMaxBytes)
	entry, err := instance.Files().Write(r.URL.Query().Get("path"), body, r.ContentLength)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			err = files.ErrTooLarge
		}
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

type pathRequest struct {
	Path string `json:"path"`
}

func (s *Server) handleCreateFolder(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body pathRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if err := instance.Files().CreateDirectory(body.Path); err != nil {
		s.writeFileError(w, err)
		return
	}
	entry, err := instance.Files().Stat(body.Path)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, entry)
}

type renameRequest struct {
	Items []struct {
		From string `json:"from"`
		To   string `json:"to"`
	} `json:"items"`
}

func (s *Server) handleRenameFiles(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body renameRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if len(body.Items) == 0 || len(body.Items) > maxBatchItems {
		writeError(w, http.StatusBadRequest, "invalid_body", "1 bis 500 Einträge erwartet.")
		return
	}
	response := FileBatchResponse{Results: make([]FileResult, 0, len(body.Items))}
	for _, item := range body.Items {
		response.Results = append(response.Results, s.batchResult(item.From, instance.Files().Rename(item.From, item.To)))
	}
	writeJSON(w, http.StatusOK, response)
}

type copyRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
}

func (s *Server) handleCopyFile(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body copyRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if err := instance.Files().Copy(r.Context(), body.From, body.To); err != nil {
		s.writeFileError(w, err)
		return
	}
	entry, err := instance.Files().Stat(body.To)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, entry)
}

type deleteRequest struct {
	Paths []string `json:"paths"`
}

func (s *Server) handleDeleteFiles(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body deleteRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if len(body.Paths) == 0 || len(body.Paths) > maxBatchItems {
		writeError(w, http.StatusBadRequest, "invalid_body", "1 bis 500 Pfade erwartet.")
		return
	}
	response := FileBatchResponse{Results: make([]FileResult, 0, len(body.Paths))}
	for _, path := range body.Paths {
		response.Results = append(response.Results, s.batchResult(path, instance.Files().Delete(path)))
	}
	writeJSON(w, http.StatusOK, response)
}

type chmodRequest struct {
	Items []struct {
		Path string `json:"path"`
		Mode string `json:"mode"`
	} `json:"items"`
}

func (s *Server) handleChmodFiles(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body chmodRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if len(body.Items) == 0 || len(body.Items) > maxBatchItems {
		writeError(w, http.StatusBadRequest, "invalid_body", "1 bis 500 Einträge erwartet.")
		return
	}
	response := FileBatchResponse{Results: make([]FileResult, 0, len(body.Items))}
	for _, item := range body.Items {
		mode, err := files.ParseMode(item.Mode)
		if err == nil {
			err = instance.Files().Chmod(item.Path, mode)
		}
		response.Results = append(response.Results, s.batchResult(item.Path, err))
	}
	writeJSON(w, http.StatusOK, response)
}

type compressRequest struct {
	Root   string   `json:"root"`
	Files  []string `json:"files"`
	Format string   `json:"format"`
}

func (s *Server) handleCompressFiles(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body compressRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if len(body.Files) == 0 || len(body.Files) > maxBatchItems {
		writeError(w, http.StatusBadRequest, "invalid_body", "1 bis 500 Einträge erwartet.")
		return
	}
	job, err := instance.Files().StartCompress(body.Root, body.Files, body.Format)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

type decompressRequest struct {
	Path        string `json:"path"`
	Destination string `json:"destination"`
}

func (s *Server) handleDecompressFile(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body decompressRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	if _, err := instance.Files().Stat(body.Path); err != nil {
		s.writeFileError(w, err)
		return
	}
	job, err := instance.Files().StartDecompress(body.Path, body.Destination)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

type pullRequest struct {
	URL       string `json:"url"`
	Directory string `json:"directory"`
	Name      string `json:"name"`
}

func (s *Server) handlePullFile(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body pullRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	job, err := instance.Files().StartPull(body.URL, body.Directory, body.Name)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

type sftpImportRequest struct {
	files.SFTPSource
	Directory string `json:"directory"`
}

// POST /api/servers/{uuid}/files/sftp-import holt Dateien von einem anderen Server per SFTP.
func (s *Server) handleSFTPImport(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	var body sftpImportRequest
	if !readJSON(w, r, maxFileRequestBytes, &body) {
		return
	}
	job, err := instance.Files().StartSFTPImport(body.SFTPSource, body.Directory)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleListFileJobs(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, FileJobList{Jobs: instance.Files().Jobs()})
}

func (s *Server) handleCancelFileJob(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	if err := instance.Files().CancelJob(r.PathValue("id")); err != nil {
		s.writeFileError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
