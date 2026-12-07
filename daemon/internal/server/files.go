package server

import "github.com/lostevo/gameserverpanel/daemon/internal/files"

// Files sind die Dateien des Servers (Dateimanager, Uploads, SFTP).
func (s *Server) Files() *files.Filesystem { return s.files }

// serverQuota rechnet Dateiänderungen auf den gemessenen Speicherplatz an; die nächste Messung
// (RunDiskMonitor) ersetzt den Wert wieder durch die tatsächliche Belegung.
type serverQuota struct{ s *Server }

// Available ist der freie Platz bis zum Disk-Limit, −1 ohne Limit.
func (q serverQuota) Available() int64 {
	q.s.mu.Lock()
	defer q.s.mu.Unlock()
	limit := q.s.diskLimitBytes()
	if limit <= 0 {
		return -1
	}
	return max(limit-q.s.diskBytes, 0)
}

// Adjust verrechnet geschriebene oder gelöschte Byte.
func (q serverQuota) Adjust(delta int64) {
	q.s.mu.Lock()
	defer q.s.mu.Unlock()
	q.s.diskBytes = max(q.s.diskBytes+delta, 0)
}

func (s *Server) newFilesystem(cfg Config) *files.Filesystem {
	return files.New(files.Options{
		Root:     s.VolumePath(),
		UID:      s.env.ContainerUID,
		GID:      s.env.ContainerGID,
		Quota:    serverQuota{s: s},
		Denylist: cfg.FileDenylist,
		Logger:   s.logger(),
		Pull:     s.env.FilePull,
	})
}
