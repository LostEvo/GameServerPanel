/**
 * systemd-Units für das Selbstupdate des Daemons, eingebettet in das Installationsskript
 * (`GET /api/install/node`). Müssen mit deploy/daemon/gsp-daemon-update.{path,service} übereinstimmen;
 * das prüft daemon-units.test.ts.
 */
export const DAEMON_UPDATE_PATH_UNIT = `[Unit]
Description=Vom Panel vorbereitetes Update des Caracal-Daemons erkennen
Documentation=https://github.com/LostEvo/GameServerPanel/blob/main/docs/UPDATES.md

[Path]
# Der Daemon legt die Datei an, sobald die neue Binary geladen und geprüft ist.
# Bei abweichendem system.data_directory den Pfad hier anpassen.
PathExists=/var/lib/gsp/update/ready
Unit=gsp-daemon-update.service

[Install]
WantedBy=multi-user.target
`;

export const DAEMON_UPDATE_SERVICE_UNIT = `[Unit]
Description=Update des Caracal-Daemons installieren
Documentation=https://github.com/LostEvo/GameServerPanel/blob/main/docs/UPDATES.md
After=gsp-daemon.service

[Service]
# Ersetzt /usr/local/bin/gsp-daemon (und ggf. gsp-daemon.service) und startet den Daemon neu; startet die
# neue Version nicht, kehrt die alte zurück. Laufende Game-Server laufen weiter.
Type=oneshot
User=root
ExecStart=/usr/local/bin/gsp-daemon -config /etc/gsp/config.yml apply-update
TimeoutStartSec=5min
`;
