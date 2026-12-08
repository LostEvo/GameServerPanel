#!/usr/bin/env bash
# Aktualisiert das Panel und stellt den Nodes die passende Daemon-Version bereit. Die Nodes holen sie sich
# danach selbst (Admin → Updates, automatisch oder per Klick). Anleitung: docs/UPDATES.md
#
#   sudo deploy/update.sh               Nach Updates suchen und nach Rückfrage installieren
#   sudo deploy/update.sh update --yes  Ohne Rückfrage installieren
#   sudo deploy/update.sh check         Nur nach Updates suchen
#   sudo deploy/update.sh daemon        Nur die Daemon-Binaries für die Nodes (neu) bereitstellen
#   sudo deploy/update.sh install       Update-Dienst einrichten, damit der Button im Panel funktioniert
#   sudo deploy/update.sh status        Zustand des letzten Updates anzeigen
#
# Zwei Betriebsarten, abhängig von GSP_REGISTRY in deploy/.env:
#   leer   eigener Build aus diesem Git-Checkout (git pull, docker compose up --build)
#   gesetzt fertige Images aus GitHub-Releases (GSP_TAG wird auf das neueste Release gesetzt)
set -Eeuo pipefail

# Das Skript ändert sich beim Update selbst (git pull); bash liest Skripte stückweise. Deshalb läuft
# immer eine Kopie.
if [[ -z ${GSP_UPDATE_COPY:-} ]]; then
  root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  copy=$(mktemp /tmp/gsp-update.XXXXXX)
  cp "${BASH_SOURCE[0]}" "$copy"
  GSP_UPDATE_COPY=$copy GSP_UPDATE_ROOT=$root exec bash "$copy" "$@"
fi
trap 'rm -f "$GSP_UPDATE_COPY"' EXIT

ROOT=$GSP_UPDATE_ROOT
DEPLOY=$ROOT/deploy
ENV_FILE=$DEPLOY/.env
STATE=$DEPLOY/update
INBOX=$STATE/inbox
DAEMON_DIR=$STATE/daemon
LOG=$STATE/update.log
# Nutzer im Panel-Container (node), schreibt Aufträge nach inbox/
PANEL_UID=1000
DAEMON_ARCHES=(amd64 arm64)

info() { printf '\033[1;35m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWarnung:\033[0m %s\n' "$*" >&2; }
fail() {
  printf '\033[1;31mFehler:\033[0m %s\n' "$*" >&2
  if [[ -n ${STATUS_ACTION:-} ]]; then
    trap - ERR
    write_status failed "$*"
  fi
  exit 1
}

# ───────────────────────────── Hilfsfunktionen ─────────────────────────────

json_str() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/}
  s=${s//$'\t'/\\t}
  printf '"%s"' "$s"
}

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# Wert aus deploy/.env (ohne die Datei als Shell-Code auszuführen)
env_value() {
  [[ -f $ENV_FILE ]] || return 0
  local line
  line=$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}
  line=${line#\"}
  printf '%s' "$line"
}

set_env_value() {
  local key=$1 value=$2
  if grep -qE "^$key=" "$ENV_FILE"; then
    sed -i "s|^$key=.*|$key=$value|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
  fi
}

write_atomic() {
  local target=$1 temp
  temp=$(mktemp "$target.XXXXXX")
  cat >"$temp"
  chmod 644 "$temp"
  mv "$temp" "$target"
}

mode() {
  if [[ -n $(env_value GSP_REGISTRY) ]]; then echo release; else echo git; fi
}

git_() { git -C "$ROOT" -c safe.directory='*' "$@"; }

github_repo() {
  local repo
  repo=$(env_value GSP_GITHUB_REPO)
  printf '%s' "${repo:-lostevo/gameserverpanel}"
}

# Version wie im Daemon-Makefile, damit Panel und Daemon dieselbe Bezeichnung tragen
current_version() {
  if [[ $(mode) == release ]]; then
    env_value GSP_TAG
  else
    git_ describe --tags --always --dirty 2>/dev/null | sed 's/^daemon-v//' | grep . || echo dev
  fi
}

# Version, mit der Panel und Worker zuletzt erfolgreich gestartet wurden
deployed_version() {
  if [[ -f $STATE/deployed ]]; then
    tr -d '[:space:]' <"$STATE/deployed"
  else
    current_version
  fi
}

compose() {
  docker compose -f "$DEPLOY/docker-compose.yml" "$@"
}

compose_up() {
  local args=(up -d --remove-orphans)
  [[ $(mode) == git ]] && args+=(--build)
  [[ $(env_value GSP_NO_CADDY) == true ]] && args+=(--scale caddy=0)
  compose "${args[@]}"
}

require_root() {
  [[ $EUID -eq 0 ]] || fail "Bitte mit sudo bzw. als root ausführen."
}

ensure_state_dir() {
  install -d -m 0755 "$STATE" "$DAEMON_DIR"
  install -d -m 0750 -o "$PANEL_UID" -g "$PANEL_UID" "$INBOX"
}

# ───────────────────────────── Status für das Panel ─────────────────────────────

STATUS_ID=""
STATUS_ACTION=""
STATUS_STARTED=""
STATUS_FROM=""
STATUS_TO=""

write_status() {
  local state=$1 message=$2 finished=null
  [[ $state == running ]] || finished=$(json_str "$(now)")
  write_atomic "$STATE/status.json" <<JSON
{"id":$(json_str "$STATUS_ID"),"action":$(json_str "$STATUS_ACTION"),"state":$(json_str "$state"),"message":$(json_str "$message"),"from":$(json_str "$STATUS_FROM"),"to":$(json_str "$STATUS_TO"),"startedAt":$(json_str "$STATUS_STARTED"),"finishedAt":$finished}
JSON
}

step() {
  info "$1"
  [[ -n $STATUS_ACTION ]] && write_status running "$1"
  return 0
}

on_error() {
  local code=$?
  if [[ -n $STATUS_ACTION ]]; then
    write_status failed "${CURRENT_STEP:-Update} fehlgeschlagen (Exit-Code $code). Details im Protokoll."
  fi
  exit "$code"
}

# ───────────────────────────── Suche nach Updates ─────────────────────────────

LATEST=""
UPDATE_AVAILABLE=false

check() {
  local current checkout mode_name error="" commits="[]" behind=0
  mode_name=$(mode)
  current=$(deployed_version)
  checkout=$(current_version)
  if [[ $mode_name == git ]]; then
    if ! git_ fetch --quiet --tags origin 2>/tmp/gsp-fetch.err; then
      error="git fetch fehlgeschlagen: $(tail -n 1 /tmp/gsp-fetch.err)"
    elif ! git_ rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1; then
      error="Der Branch $(git_ rev-parse --abbrev-ref HEAD) hat keinen Upstream (git branch --set-upstream-to)."
    else
      behind=$(git_ rev-list --count 'HEAD..@{u}')
      LATEST=$(git_ describe --tags --always '@{u}' | sed 's/^daemon-v//')
      local list="" sha subject
      while IFS=$'\t' read -r sha subject; do
        [[ -n $sha ]] || continue
        list+="${list:+,}{\"sha\":$(json_str "$sha"),\"subject\":$(json_str "$subject")}"
      done < <(git_ log --format='%h%x09%s' -n 30 'HEAD..@{u}')
      commits="[$list]"
    fi
    rm -f /tmp/gsp-fetch.err
    [[ $behind -gt 0 ]] && UPDATE_AVAILABLE=true
    # Ein abgebrochenes Update: Code schon neu, Panel läuft noch mit dem alten Stand
    if [[ $behind -eq 0 && $checkout != "$current" ]]; then
      UPDATE_AVAILABLE=true
      LATEST=$checkout
    fi
  else
    local response
    if response=$(curl -fsSL --max-time 30 -H 'Accept: application/vnd.github+json' \
      "https://api.github.com/repos/$(github_repo)/releases/latest" 2>&1); then
      LATEST=$(printf '%s' "$response" | grep -m1 -o '"tag_name": *"[^"]*"' | sed 's/.*"\([^"]*\)"$/\1/; s/^v//')
      [[ -n $LATEST ]] || error="Antwort von GitHub ohne tag_name"
      [[ -n $LATEST && $LATEST != "$current" ]] && UPDATE_AVAILABLE=true
    else
      error="GitHub-Releases nicht abrufbar: ${response##*$'\n'}"
    fi
  fi
  [[ -n $LATEST ]] || LATEST=$current
  write_atomic "$STATE/state.json" <<JSON
{"mode":$(json_str "$mode_name"),"current":$(json_str "$current"),"latest":$(json_str "$LATEST"),"updateAvailable":$UPDATE_AVAILABLE,"behind":$behind,"commits":$commits,"checkedAt":$(json_str "$(now)"),"error":$( [[ -n $error ]] && json_str "$error" || echo null)}
JSON
  if [[ -n $error ]]; then
    warn "$error"
    return 1
  fi
  if $UPDATE_AVAILABLE; then
    info "Update verfügbar: $current → $LATEST"
  else
    info "Aktuell: $current"
  fi
}

# ───────────────────────────── Daemon-Binaries für die Nodes ─────────────────────────────

file_entry() {
  local file=$1 name sum size
  name=$(basename "$file")
  sum=$(sha256sum "$file" | cut -d' ' -f1)
  size=$(stat -c %s "$file")
  printf '{"name":%s,"sha256":"%s","size":%s}' "$(json_str "$name")" "$sum" "$size"
}

# Baut bzw. lädt die Daemon-Binaries nach $STATE/.daemon-next; publish_daemon gibt sie frei.
prepare_daemon() {
  local version=$1 work="$STATE/.daemon-next" binaries="" arch
  rm -rf "$work"
  install -d -m 0755 "$work"
  if [[ $(mode) == git ]]; then
    local go_version
    go_version=$(awk '/^go /{print $2}' "$ROOT/daemon/go.mod" | cut -d. -f1,2)
    for arch in "${DAEMON_ARCHES[@]}"; do
      CURRENT_STEP="Daemon bauen ($arch)"
      step "Baue Daemon $version für linux-$arch …"
      docker run --rm -v "$ROOT:/src" -v gsp-go-cache:/go/pkg/mod -w /src/daemon \
        "golang:$go_version" make build GOARCH="$arch" VERSION="$version" >/dev/null
      cp "$ROOT/daemon/dist/gsp-daemon-linux-$arch" "$work/"
    done
    cp "$DEPLOY/daemon/gsp-daemon.service" "$work/"
  else
    CURRENT_STEP="Daemon herunterladen"
    step "Lade Daemon $version aus dem Release …"
    local base="https://github.com/$(github_repo)/releases/download/v$version" file
    for file in gsp-daemon-linux-amd64 gsp-daemon-linux-arm64 gsp-daemon.service SHA256SUMS; do
      curl -fsSL --max-time 600 -o "$work/$file" "$base/$file"
    done
    (cd "$work" && sha256sum -c --ignore-missing --quiet SHA256SUMS) || fail "Prüfsummen des Releases stimmen nicht."
    rm -f "$work/SHA256SUMS"
  fi
  chmod 644 "$work"/*
  for arch in "${DAEMON_ARCHES[@]}"; do
    binaries+="${binaries:+,}\"linux-$arch\":$(file_entry "$work/gsp-daemon-linux-$arch")"
  done
  cat >"$work/manifest.json" <<JSON
{"version":$(json_str "$version"),"binaries":{$binaries},"service":$(file_entry "$work/gsp-daemon.service")}
JSON
}

publish_daemon() {
  local work="$STATE/.daemon-next" version
  [[ -f $work/manifest.json ]] || return 0
  rm -rf "$DAEMON_DIR.old"
  if [[ -d $DAEMON_DIR ]]; then mv "$DAEMON_DIR" "$DAEMON_DIR.old"; fi
  mv "$work" "$DAEMON_DIR"
  rm -rf "$DAEMON_DIR.old"
  version=$(grep -o '"version":"[^"]*"' "$DAEMON_DIR/manifest.json" | head -n 1 | cut -d'"' -f4)
  info "Daemon $version für die Nodes bereitgestellt ($DAEMON_DIR)"
}

daemon_ready_for() {
  [[ -f $DAEMON_DIR/manifest.json ]] && grep -q "\"version\":$(json_str "$1")" "$DAEMON_DIR/manifest.json"
}

# ───────────────────────────── Update ─────────────────────────────

wait_for_panel() {
  local port url
  port=$(env_value PANEL_PORT)
  url="http://127.0.0.1:${port:-3000}/api/health"
  for _ in $(seq 1 90); do
    curl -fsS --max-time 5 "$url" >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}

update() {
  local assume_yes=$1 from
  [[ -f $ENV_FILE ]] || fail "$ENV_FILE fehlt."
  from=$(deployed_version)
  STATUS_FROM=$from
  CURRENT_STEP="Suche nach Updates"
  step "Suche nach Updates …"
  check || fail "Suche nach Updates fehlgeschlagen."
  STATUS_TO=$LATEST

  if ! $UPDATE_AVAILABLE; then
    if ! daemon_ready_for "$from"; then
      prepare_daemon "$from"
      publish_daemon
    fi
    [[ -n $STATUS_ACTION ]] && write_status succeeded "Bereits aktuell ($from)."
    return 0
  fi

  if [[ $assume_yes != yes ]]; then
    read -r -p "Von $from auf $LATEST aktualisieren? [j/N] " answer
    [[ $answer =~ ^[jJyY]$ ]] || fail "Abgebrochen."
  fi

  CURRENT_STEP="Datenbank sichern"
  step "Sichere die Datenbank …"
  if compose ps --status running --services 2>/dev/null | grep -qx backup; then
    compose exec -T backup bash /backup.sh now
  else
    warn "Dienst backup läuft nicht, Sicherung übersprungen."
  fi

  if [[ $(mode) == git ]]; then
    CURRENT_STEP="git pull"
    step "Hole den neuen Stand ($LATEST) …"
    git_ merge --ff-only --quiet '@{u}' 
  else
    CURRENT_STEP="Images laden"
    step "Lade die Images für $LATEST …"
    set_env_value GSP_TAG "$LATEST"
    compose pull --quiet panel worker migrate
  fi
  local to
  to=$(current_version)
  STATUS_TO=$to

  CURRENT_STEP="Daemon bereitstellen"
  prepare_daemon "$to"

  CURRENT_STEP="Panel neu starten"
  step "Baue und starte Panel und Worker neu (Migrationen laufen automatisch) …"
  compose_up

  CURRENT_STEP="Panel prüfen"
  step "Warte auf das Panel …"
  wait_for_panel || fail "Das Panel antwortet nach dem Update nicht. Protokoll: docker compose -f deploy/docker-compose.yml logs panel migrate"
  printf '%s\n' "$to" >"$STATE/deployed"
  # Erst jetzt: Die Nodes holen sich den neuen Daemon, sobald das neue Panel läuft.
  publish_daemon
  check >/dev/null 2>&1 || true
  [[ -n $STATUS_ACTION ]] && write_status succeeded "Aktualisiert von $from auf $to. Die Nodes folgen automatisch bzw. unter Admin → Updates."
  info "Fertig: $from → $to"
}

# ───────────────────────────── Aufträge aus dem Panel ─────────────────────────────

handle_request() {
  local request action id
  shopt -s nullglob
  local requests=("$INBOX"/*.json)
  shopt -u nullglob
  [[ ${#requests[@]} -gt 0 ]] || return 0
  # Nur der neueste Auftrag zählt
  request=$(ls -1t "${requests[@]}" | head -n 1)
  action=$(grep -o '"action" *: *"[a-z]*"' "$request" | sed 's/.*"\([a-z]*\)"$/\1/' || true)
  id=$(grep -o '"id" *: *"[A-Za-z0-9_-]*"' "$request" | sed 's/.*"\([^"]*\)"$/\1/' || true)
  rm -f "${requests[@]}"
  case $action in
    check)
      check || true
      ;;
    update)
      STATUS_ID=$id
      STATUS_ACTION=update
      STATUS_STARTED=$(now)
      trap on_error ERR
      update yes
      ;;
    *)
      warn "Unbekannter Auftrag in $request"
      ;;
  esac
}

# ───────────────────────────── Einrichtung ─────────────────────────────

install_updater() {
  require_root
  command -v systemctl >/dev/null || fail "systemd wird benötigt."
  command -v docker >/dev/null || fail "Docker wird benötigt."
  [[ -f $ENV_FILE ]] || fail "$ENV_FILE fehlt. Erst das Panel installieren (docs/BETRIEB.md)."
  ensure_state_dir
  local unit
  for unit in gsp-update.service gsp-update.path gsp-update-check.service gsp-update-check.timer; do
    sed "s|@ROOT@|$ROOT|g" "$DEPLOY/updater/$unit" >"/etc/systemd/system/$unit"
    chmod 644 "/etc/systemd/system/$unit"
  done
  systemctl daemon-reload
  systemctl enable --now gsp-update.path gsp-update-check.timer >/dev/null
  write_atomic "$STATE/updater.json" <<JSON
{"mode":$(json_str "$(mode)"),"installedAt":$(json_str "$(now)")}
JSON
  info "Update-Dienst eingerichtet (gsp-update.path, tägliche Suche mit gsp-update-check.timer)."
  check || true
  local version
  version=$(current_version)
  [[ -f $STATE/deployed ]] || printf '%s\n' "$version" >"$STATE/deployed"
  if ! daemon_ready_for "$version"; then
    prepare_daemon "$version"
    publish_daemon
  fi
  info "Panel neu starten, damit es den Update-Ordner sieht …"
  compose_up >/dev/null
  info "Fertig. Updates jetzt unter Admin → Updates im Panel."
}

show_status() {
  [[ -f $STATE/state.json ]] && { echo "Suche:  $(cat "$STATE/state.json")"; }
  [[ -f $STATE/status.json ]] && { echo "Update: $(cat "$STATE/status.json")"; }
  [[ -f $DAEMON_DIR/manifest.json ]] && { echo "Daemon: $(cat "$DAEMON_DIR/manifest.json")"; }
  return 0
}

# ───────────────────────────── Einstieg ─────────────────────────────

command=${1:-update}
shift || true
assume_yes=no
for arg in "$@"; do
  case $arg in
    --yes | -y) assume_yes=yes ;;
    *) fail "Unbekannte Option $arg" ;;
  esac
done

case $command in
  check)
    require_root
    ensure_state_dir
    check
    ;;
  update)
    require_root
    ensure_state_dir
    exec 9>"$STATE/.lock"
    flock -n 9 || fail "Es läuft bereits ein Update."
    STATUS_ACTION=update
    STATUS_STARTED=$(now)
    trap on_error ERR
    update "$assume_yes" 2>&1 | tee "$LOG"
    exit "${PIPESTATUS[0]}"
    ;;
  daemon)
    require_root
    ensure_state_dir
    prepare_daemon "$(current_version)"
    publish_daemon
    ;;
  handle-request)
    require_root
    ensure_state_dir
    exec 9>"$STATE/.lock"
    flock -n 9 || exit 0
    handle_request >"$LOG" 2>&1
    ;;
  install)
    install_updater
    ;;
  status)
    show_status
    ;;
  -h | --help | help)
    sed -n '2,16p' "$GSP_UPDATE_COPY" | sed 's/^# \{0,1\}//'
    ;;
  *)
    fail "Unbekannter Befehl $command (help zeigt die Befehle)"
    ;;
esac
