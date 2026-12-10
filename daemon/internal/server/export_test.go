package server

import "time"

// SetGitProgressInterval verkürzt in Tests den Abstand der Fortschrittszeilen; die Rückgabe stellt ihn wieder her.
func SetGitProgressInterval(interval time.Duration) func() {
	previous := gitProgressInterval
	gitProgressInterval = interval
	return func() { gitProgressInterval = previous }
}
