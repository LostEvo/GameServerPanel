#!/usr/bin/env bash
# Installiert oder aktualisiert den GameServerPanel-Daemon auf einer Node (Ubuntu/Debian mit systemd).
#
#   sudo ./install-daemon.sh /pfad/zu/gsp-daemon-linux-amd64
#
# Danach die Konfiguration aus dem Panel (Nodes → Node → Konfiguration) nach /etc/gsp/config.yml
# kopieren; liegt sie schon dort, wird der Daemon sofort (neu) gestartet.
set -euo pipefail

BINARY_TARGET=/usr/local/bin/gsp-daemon
CONFIG_DIR=/etc/gsp
CONFIG_FILE=$CONFIG_DIR/config.yml
DATA_DIR=/var/lib/gsp
UNIT_TARGET=/etc/systemd/system/gsp-daemon.service
UPDATE_UNITS=(gsp-daemon-update.path gsp-daemon-update.service)
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

firewall_hint() {
  cat <<HINWEIS

Firewall: Folgende Ports müssen von außen erreichbar sein (z. B. mit ufw):
  sudo ufw allow 8443/tcp           # Daemon-API (bzw. 443, wenn Caddy davor steht)
  sudo ufw allow 2022/tcp           # SFTP
  sudo ufw allow 80/tcp             # nur bei tls.mode "acme" (Let's Encrypt)
  sudo ufw allow 25565:25600/tcp    # Ports der Game-Server (Allocations im Panel), ggf. auch /udp
Docker umgeht ufw für veröffentlichte Container-Ports; die Game-Server-Ports sind also offen,
sobald ein Server läuft. Siehe docs/BETRIEB.md.
HINWEIS
}

info() { printf '\033[1;35m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWarnung:\033[0m %s\n' "$*" >&2; }
fail() {
  printf '\033[1;31mFehler:\033[0m %s\n' "$*" >&2
  exit 1
}

[[ $# -eq 1 ]] || fail "Aufruf: sudo $0 /pfad/zu/gsp-daemon-linux-amd64"
SOURCE_BINARY=$1
[[ $EUID -eq 0 ]] || fail "Bitte mit sudo bzw. als root ausführen."
[[ $(uname -s) == Linux ]] || fail "Der Daemon läuft nur unter Linux."
command -v systemctl >/dev/null || fail "systemd wird benötigt."
[[ -f $SOURCE_BINARY ]] || fail "Binary $SOURCE_BINARY nicht gefunden."
[[ -f $SCRIPT_DIR/gsp-daemon.service ]] || fail "gsp-daemon.service fehlt neben diesem Skript."
for unit in "${UPDATE_UNITS[@]}"; do
  [[ -f $SCRIPT_DIR/$unit ]] || fail "$unit fehlt neben diesem Skript."
done

chmod +x "$SOURCE_BINARY"
VERSION=$("$SOURCE_BINARY" version) || fail "$SOURCE_BINARY lässt sich nicht ausführen (falsche Architektur?)."
info "Installiere $VERSION"

if ! command -v docker >/dev/null; then
  warn "Docker ist nicht installiert. Anleitung: https://docs.docker.com/engine/install/ubuntu/"
elif ! docker info >/dev/null 2>&1; then
  warn "Docker ist installiert, läuft aber nicht (systemctl enable --now docker)."
fi

install -m 0755 "$SOURCE_BINARY" "$BINARY_TARGET"
install -d -m 0700 "$CONFIG_DIR" "$DATA_DIR"
install -m 0644 "$SCRIPT_DIR/gsp-daemon.service" "$UNIT_TARGET"
# Updates per Klick im Panel (docs/UPDATES.md)
for unit in "${UPDATE_UNITS[@]}"; do
  install -m 0644 "$SCRIPT_DIR/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable gsp-daemon >/dev/null 2>&1
systemctl enable --now gsp-daemon-update.path >/dev/null 2>&1
info "Binary nach $BINARY_TARGET, Dienste gsp-daemon und gsp-daemon-update.path eingerichtet"

if [[ ! -f $CONFIG_FILE ]]; then
  cat <<HINWEIS

Noch keine Konfiguration vorhanden. Nächste Schritte:
  1. Im Panel unter Nodes → Node → Konfiguration den Inhalt kopieren.
  2. sudo nano $CONFIG_FILE   (einfügen, speichern)
  3. sudo chmod 600 $CONFIG_FILE
  4. sudo systemctl restart gsp-daemon
  5. journalctl -u gsp-daemon -f   (Protokoll ansehen)
HINWEIS
  firewall_hint
  exit 0
fi

chmod 600 "$CONFIG_FILE"
"$BINARY_TARGET" -config "$CONFIG_FILE" check-config || fail "Konfiguration fehlerhaft, Daemon nicht gestartet."
systemctl restart gsp-daemon
sleep 2
if systemctl is-active --quiet gsp-daemon; then
  info "Daemon läuft. Protokoll: journalctl -u gsp-daemon -f"
  firewall_hint
else
  journalctl -u gsp-daemon -n 20 --no-pager >&2 || true
  fail "Daemon startet nicht, siehe Protokoll oben."
fi
