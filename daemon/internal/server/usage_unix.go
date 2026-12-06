//go:build unix

package server

import (
	"io/fs"
	"syscall"
)

// fileUsage liefert belegte Byte (Blöcke), Inode und Anzahl der Hardlinks einer Datei.
func fileUsage(info fs.FileInfo) (size int64, inode uint64, links uint64) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return info.Size(), 0, 1
	}
	return int64(stat.Blocks) * 512, stat.Ino, uint64(stat.Nlink)
}
