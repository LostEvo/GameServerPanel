import { DAEMON_UPDATE_PATH_UNIT, DAEMON_UPDATE_SERVICE_UNIT } from "./daemon-units";

/** Einmal-Token für den Installationsbefehl einer Node. */
export const INSTALL_TOKEN_PREFIX = "gspi_";
export const INSTALL_TOKEN_PATTERN = /^gspi_[A-Za-z0-9_-]{32}$/;
/** So lange gilt ein erzeugter Installationsbefehl. */
export const INSTALL_TOKEN_TTL_MS = 60 * 60 * 1000;

/** Wert in einfachen Anführungszeichen für bash. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Der Befehl, den das Panel zum Kopieren anzeigt. */
export function nodeInstallCommand(panelUrl: string, token: string): string {
  return `curl -fsSL ${shellQuote(`${panelUrl}/api/install/node`)} | sudo bash -s -- ${token}`;
}

/**
 * Installationsskript für eine Node (`GET /api/install/node`). Es enthält keine Geheimnisse; die
 * Konfiguration mit dem Node-Token holt es mit dem Einmal-Token, Binary und Unit danach mit dem Node-Token
 * über dieselbe Route wie das Selbstupdate.
 */
export function renderNodeInstallScript(panelUrl: string): string {
  return `#!/usr/bin/env bash
# Caracal: Node einrichten. Den Befehl dafür erzeugt das Panel unter Admin → Nodes → Node → Konfiguration:
#   curl -fsSL ${panelUrl}/api/install/node | sudo bash -s -- <Einmal-Token> [--no-docker] [--no-firewall]
#
# Installiert bei Bedarf Docker, lädt Daemon und Konfiguration vom Panel, richtet die systemd-Dienste ein,
# öffnet bei aktivem ufw die Ports von Daemon und SFTP und startet den Daemon.
set -euo pipefail

PANEL=${shellQuote(panelUrl)}
BINARY_TARGET=/usr/local/bin/gsp-daemon
CONFIG_DIR=/etc/gsp
CONFIG_FILE=$CONFIG_DIR/config.yml
DATA_DIR=/var/lib/gsp
UNIT_DIR=/etc/systemd/system

info() { printf '\\033[1;33m==>\\033[0m %s\\n' "$*"; }
warn() { printf '\\033[1;33mWarnung:\\033[0m %s\\n' "$*" >&2; }
fail() {
  printf '\\033[1;31mFehler:\\033[0m %s\\n' "$*" >&2
  exit 1
}

# Das Skript kommt per Pipe; main läuft erst, wenn bash es vollständig gelesen hat. So kann kein Befehl,
# der von stdin liest, den Rest des Skripts verschlucken.
main() {
TOKEN=""
INSTALL_DOCKER=yes
FIREWALL=yes
for arg in "$@"; do
  case $arg in
    --no-docker) INSTALL_DOCKER=no ;;
    --no-firewall) FIREWALL=no ;;
    gspi_*) TOKEN=$arg ;;
    *) fail "Unbekannte Option $arg" ;;
  esac
done
[[ -n $TOKEN ]] || fail "Einmal-Token fehlt. Den vollständigen Befehl im Panel erzeugen (Nodes → Node → Konfiguration)."
[[ $EUID -eq 0 ]] || fail "Bitte mit sudo bzw. als root ausführen."
[[ $(uname -s) == Linux ]] || fail "Der Daemon läuft nur unter Linux."
command -v systemctl >/dev/null || fail "systemd wird benötigt."
command -v curl >/dev/null || fail "curl wird benötigt."

case $(uname -m) in
  x86_64 | amd64) ARCH=amd64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) fail "Architektur $(uname -m) wird nicht unterstützt (nur amd64 und arm64)." ;;
esac

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# ── Docker ──
if ! command -v docker >/dev/null; then
  if [[ $INSTALL_DOCKER == yes ]]; then
    info "Installiere Docker (get.docker.com) …"
    curl -fsSL https://get.docker.com -o "$WORK/get-docker.sh"
    sh "$WORK/get-docker.sh" >"$WORK/docker.log" 2>&1 || {
      tail -n 20 "$WORK/docker.log" >&2
      fail "Docker ließ sich nicht installieren. Anleitung: https://docs.docker.com/engine/install/"
    }
  else
    warn "Docker ist nicht installiert. Ohne Docker startet kein Game-Server."
  fi
fi
if command -v docker >/dev/null && ! docker info >/dev/null 2>&1; then
  info "Starte Docker …"
  systemctl enable --now docker >/dev/null 2>&1 || warn "Docker läuft nicht (systemctl status docker)."
fi

# ── Konfiguration (verbraucht den Einmal-Token) ──
info "Hole die Konfiguration vom Panel …"
status=$(curl -sS -o "$WORK/config.yml" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$PANEL/api/install/node/config") ||
  fail "Panel $PANEL nicht erreichbar (DNS, Firewall, Zertifikat?)."
case $status in
  200) ;;
  401 | 404) fail "Der Befehl ist abgelaufen oder wurde schon verwendet. Im Panel einen neuen erzeugen." ;;
  429) fail "Zu viele Versuche. Bitte in einigen Minuten erneut versuchen." ;;
  *) fail "Das Panel antwortet mit HTTP $status." ;;
esac
TOKEN_ID=$(sed -n 's/^token_id: "\\(.*\\)"$/\\1/p' "$WORK/config.yml")
NODE_TOKEN=$(sed -n 's/^token: "\\(.*\\)"$/\\1/p' "$WORK/config.yml")
[[ -n $TOKEN_ID && -n $NODE_TOKEN ]] || fail "Unerwartete Konfiguration vom Panel."

download() {
  local name=$1 code
  code=$(curl -sS -o "$WORK/$name" -w '%{http_code}' -H "Authorization: Bearer $TOKEN_ID.$NODE_TOKEN" "$PANEL/api/remote/daemon/files/$name") ||
    fail "Download von $name fehlgeschlagen."
  case $code in
    200) ;;
    404) fail "Das Panel bietet noch keine Daemon-Dateien an. Auf dem Panel-Server einmal ausführen: sudo deploy/update.sh install" ;;
    *) fail "Download von $name: HTTP $code." ;;
  esac
}

# ── Daemon ──
info "Lade den Daemon für linux-$ARCH …"
download "gsp-daemon-linux-$ARCH"
download gsp-daemon.service
chmod +x "$WORK/gsp-daemon-linux-$ARCH"
VERSION=$("$WORK/gsp-daemon-linux-$ARCH" version) || fail "Die geladene Binary lässt sich nicht ausführen."
info "Installiere $VERSION"

if systemctl is-active --quiet gsp-daemon; then
  systemctl stop gsp-daemon
fi
install -m 0755 "$WORK/gsp-daemon-linux-$ARCH" "$BINARY_TARGET"
install -d -m 0700 "$CONFIG_DIR" "$DATA_DIR"
if [[ -f $CONFIG_FILE ]]; then
  backup="$CONFIG_FILE.$(date +%Y%m%d%H%M%S).bak"
  cp -p "$CONFIG_FILE" "$backup"
  info "Bisherige Konfiguration gesichert: $backup"
fi
install -m 0600 "$WORK/config.yml" "$CONFIG_FILE"
"$BINARY_TARGET" -config "$CONFIG_FILE" check-config || fail "Die Konfiguration ist fehlerhaft."

install -m 0644 "$WORK/gsp-daemon.service" "$UNIT_DIR/gsp-daemon.service"
cat >"$UNIT_DIR/gsp-daemon-update.path" <<'UNIT'
${DAEMON_UPDATE_PATH_UNIT}UNIT
cat >"$UNIT_DIR/gsp-daemon-update.service" <<'UNIT'
${DAEMON_UPDATE_SERVICE_UNIT}UNIT
chmod 644 "$UNIT_DIR/gsp-daemon-update.path" "$UNIT_DIR/gsp-daemon-update.service"
systemctl daemon-reload
systemctl enable gsp-daemon >/dev/null 2>&1
systemctl enable --now gsp-daemon-update.path >/dev/null 2>&1
systemctl restart gsp-daemon

# ── Firewall ──
API_HOST=$(awk '/^api:/{a=1;next} /^[^ ]/{a=0} a && $1=="host:"{gsub(/"/,"",$2);print $2;exit}' "$CONFIG_FILE")
API_PORT=$(awk '/^api:/{a=1;next} /^[^ ]/{a=0} a && $1=="port:"{print $2;exit}' "$CONFIG_FILE")
SFTP_PORT=$(awk '/^sftp:/{a=1;next} /^[^ ]/{a=0} a && $1=="port:"{print $2;exit}' "$CONFIG_FILE")
TLS_MODE=$(awk '$1=="mode:"{gsub(/"/,"",$2);print $2;exit}' "$CONFIG_FILE")
ports=("$SFTP_PORT/tcp")
[[ $API_HOST == 127.0.0.1 ]] || ports+=("$API_PORT/tcp")
[[ $TLS_MODE == acme ]] && ports+=("80/tcp")
if [[ $FIREWALL == yes ]] && command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then
  for port in "\${ports[@]}"; do
    ufw allow "$port" >/dev/null && info "ufw: $port freigegeben"
  done
else
  info "Falls eine Firewall aktiv ist, diese Ports freigeben: \${ports[*]}"
fi

# ── Start prüfen ──
for _ in $(seq 1 15); do
  systemctl is-active --quiet gsp-daemon && break
  sleep 1
done
if ! systemctl is-active --quiet gsp-daemon; then
  journalctl -u gsp-daemon -n 30 --no-pager >&2 || true
  fail "Der Daemon startet nicht, siehe Protokoll oben."
fi

cat <<FERTIG

Fertig: Der Daemon läuft ($VERSION). Im Panel steht die Node innerhalb einer Minute auf „Online“.
Als Nächstes unter Admin → Nodes → Node → Allocations die Ports für Game-Server anlegen und, falls eine
Firewall aktiv ist, freigeben (tcp und udp). Protokoll des Daemons: journalctl -u gsp-daemon -f
FERTIG
if [[ $API_HOST == 127.0.0.1 ]]; then
  cat <<PROXY
Der Daemon lauscht nur lokal (Reverse-Proxy). Den Proxy für die Domain der Node einrichten, siehe
docs/BETRIEB.md, Abschnitt „Node auf demselben Server wie das Panel“.
PROXY
fi
}

main "$@" </dev/null
`;
}
