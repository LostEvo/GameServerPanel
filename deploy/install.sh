#!/usr/bin/env bash
# Installiert Caracal auf einem frischen Server (Ubuntu/Debian): Docker, Panel und Update-Dienst. Danach geht
# es im Browser weiter: https://<Domain>/setup legt das Admin-Konto und die erste Node an.
#
#   curl -fsSL https://raw.githubusercontent.com/LostEvo/GameServerPanel/main/deploy/install.sh | sudo bash
#   sudo deploy/install.sh                      (aus einem vorhandenen Checkout)
#
# Ohne Optionen fragt das Skript nach Domain, E-Mail-Adresse und ob dieser Server auch Game-Server hosten soll.
#   --domain panel.example.com       Domain des Panels (A-Record zeigt auf diesen Server)
#   --email admin@example.com        E-Mail-Adresse für Let's Encrypt
#   --node-domain node1.example.com  Dieser Server ist auch eine Node, mit dieser Domain
#   --no-node                        Dieser Server hostet keine Game-Server
#   --no-caddy                       Ports 80/443 gehören einem anderen Webserver (z. B. Apache, docs/BETRIEB.md)
#   --dir /opt/gsp                   Zielordner beim Klonen (Standard: /opt/gsp)
#   --branch main                    Branch beim Klonen
#   --yes                            Keine Rückfragen; Domain und E-Mail müssen dann angegeben sein
# Anleitung: docs/BETRIEB.md
set -Eeuo pipefail

REPO_URL=${GSP_REPO_URL:-https://github.com/LostEvo/GameServerPanel.git}

info() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWarnung:\033[0m %s\n' "$*" >&2; }
fail() {
  printf '\033[1;31mFehler:\033[0m %s\n' "$*" >&2
  exit 1
}

DOMAIN_RE='^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$'
EMAIL_RE='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'

# Fragt auf dem Terminal nach (auch wenn das Skript per Pipe kommt).
ask() {
  local prompt=$1 default=${2:-} answer
  [[ -r /dev/tty ]] || fail "Keine Rückfragen möglich (kein Terminal). Werte als Optionen angeben, siehe Kopf des Skripts."
  if [[ -n $default ]]; then
    read -r -p "$prompt [$default]: " answer </dev/tty
    printf '%s' "${answer:-$default}"
  else
    read -r -p "$prompt: " answer </dev/tty
    printf '%s' "$answer"
  fi
}

ask_yes_no() {
  local answer
  answer=$(ask "$1 (j/n)" "$2")
  [[ $answer =~ ^[jJyY] ]]
}

env_value() {
  local line
  line=$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 || true)
  printf '%s' "${line#*=}"
}

set_env_value() {
  local key=$1 value=$2
  if grep -qE "^$key=" "$ENV_FILE"; then
    sed -i "s|^$key=.*|$key=$value|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
  fi
}

# Ohne ss (iproute2) lässt sich das nicht prüfen; dann meldet Caddy einen belegten Port beim Start.
port_busy() {
  command -v ss >/dev/null || return 1
  ss -ltnH "( sport = :$1 )" 2>/dev/null | grep -q .
}

install_packages() {
  local missing=()
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  [[ ${#missing[@]} -eq 0 ]] && return 0
  command -v apt-get >/dev/null || fail "Bitte zuerst installieren: ${missing[*]}"
  info "Installiere ${missing[*]} …"
  apt-get update -qq >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}" >/dev/null
}

main() {
  local domain="" email="" node_domain="" node_choice="" no_caddy=no assume_yes=no dir=/opt/gsp branch=main
  while [[ $# -gt 0 ]]; do
    case $1 in
      --domain) domain=${2:-}; shift ;;
      --email) email=${2:-}; shift ;;
      --node-domain) node_domain=${2:-}; node_choice=yes; shift ;;
      --no-node) node_choice=no ;;
      --no-caddy) no_caddy=yes ;;
      --dir) dir=${2:-}; shift ;;
      --branch) branch=${2:-}; shift ;;
      --yes | -y) assume_yes=yes ;;
      -h | --help)
        sed -n '2,17p' "${BASH_SOURCE[0]}" 2>/dev/null | sed 's/^# \{0,1\}//'
        return 0
        ;;
      *) fail "Unbekannte Option $1" ;;
    esac
    shift
  done

  [[ $EUID -eq 0 ]] || fail "Bitte mit sudo bzw. als root ausführen."
  [[ $(uname -s) == Linux ]] || fail "Caracal läuft nur unter Linux."
  command -v systemctl >/dev/null || fail "systemd wird benötigt."
  install_packages curl git openssl

  # ── Checkout finden oder holen ──
  local script_dir="" root
  if [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} ]]; then
    script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  fi
  if [[ -n $script_dir && -f $script_dir/docker-compose.yml && -d $script_dir/../.git ]]; then
    root=$(cd "$script_dir/.." && pwd)
  elif [[ -d $dir/.git ]]; then
    root=$dir
  else
    [[ ! -e $dir || -z $(ls -A "$dir" 2>/dev/null) ]] || fail "$dir ist nicht leer und kein Caracal-Checkout. Anderen Ordner mit --dir wählen."
    info "Lade Caracal nach $dir …"
    git clone --quiet --branch "$branch" "$REPO_URL" "$dir"
    root=$dir
  fi
  DEPLOY=$root/deploy
  ENV_FILE=$DEPLOY/.env
  info "Caracal-Ordner: $root"

  # ── Fragen (nur bei der Erstinstallation) ──
  local fresh=yes
  if [[ -f $ENV_FILE ]]; then
    fresh=no
    info "deploy/.env gibt es schon: Geheimnisse bleiben, das Panel wird nur (neu) gestartet."
    domain=$(env_value PANEL_DOMAIN)
    [[ $(env_value GSP_NO_CADDY) == true ]] && no_caddy=yes
  else
    if [[ -z $domain ]]; then
      [[ $assume_yes == no ]] || fail "--domain fehlt."
      domain=$(ask "Domain des Panels (A-Record zeigt auf diesen Server), z. B. panel.example.com")
    fi
    [[ $domain =~ $DOMAIN_RE ]] || fail "„$domain“ ist keine gültige Domain."
    if [[ -z $email ]]; then
      [[ $assume_yes == no ]] || fail "--email fehlt."
      email=$(ask "E-Mail-Adresse für Let's Encrypt (Ablaufwarnungen)")
    fi
    [[ $email =~ $EMAIL_RE ]] || fail "„$email“ ist keine gültige E-Mail-Adresse."
    if [[ -z $node_choice ]]; then
      if [[ $assume_yes == yes ]]; then
        node_choice=no
      elif ask_yes_no "Sollen auf diesem Server auch Game-Server laufen?" j; then
        node_choice=yes
      else
        node_choice=no
      fi
    fi
    if [[ $node_choice == yes && -z $node_domain ]]; then
      node_domain=$(ask "Domain der Node (eigener A-Record auf diesen Server)" "node.${domain#*.}")
    fi
    if [[ $node_choice == yes ]]; then
      [[ $node_domain =~ $DOMAIN_RE ]] || fail "„$node_domain“ ist keine gültige Domain."
      [[ $node_domain != "$domain" ]] || fail "Panel und Node brauchen verschiedene Domains."
    fi

    if [[ $no_caddy == no ]] && { port_busy 80 || port_busy 443; }; then
      fail "Port 80 oder 443 ist belegt (läuft schon ein Webserver?). Entweder ihn beenden oder mit --no-caddy installieren und Apache/nginx als Reverse-Proxy einrichten (docs/BETRIEB.md, „Apache statt Caddy“)."
    fi
    local resolved
    resolved=$(getent ahosts "$domain" | awk '{print $1; exit}' || true)
    if [[ -z $resolved ]]; then
      warn "$domain zeigt noch auf keine Adresse. Das Zertifikat klappt erst, wenn der A-Record gesetzt ist."
    fi
  fi

  # ── Docker ──
  if ! command -v docker >/dev/null; then
    info "Installiere Docker (get.docker.com) …"
    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
    sh /tmp/get-docker.sh >/tmp/get-docker.log 2>&1 || {
      tail -n 20 /tmp/get-docker.log >&2
      fail "Docker ließ sich nicht installieren. Anleitung: https://docs.docker.com/engine/install/"
    }
    rm -f /tmp/get-docker.sh /tmp/get-docker.log
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  docker info >/dev/null 2>&1 || fail "Docker läuft nicht (systemctl status docker)."
  docker compose version >/dev/null 2>&1 || fail "Das Compose-Plugin fehlt (Paket docker-compose-plugin)."

  # ── deploy/.env ──
  if [[ $fresh == yes ]]; then
    info "Lege deploy/.env mit neuen Schlüsseln an …"
    install -m 600 "$DEPLOY/.env.example" "$ENV_FILE"
    set_env_value PANEL_DOMAIN "$domain"
    set_env_value APP_URL "https://$domain"
    set_env_value ACME_EMAIL "$email"
    set_env_value APP_KEY "$(openssl rand -base64 32)"
    set_env_value AUTH_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
    set_env_value DB_PASSWORD "$(openssl rand -hex 24)"
    set_env_value DB_ROOT_PASSWORD "$(openssl rand -hex 24)"
    set_env_value SETUP_TOKEN "$(openssl rand -hex 3)-$(openssl rand -hex 3)"
    set_env_value SETUP_NODE_FQDN "$node_domain"
    if [[ $no_caddy == yes ]]; then
      set_env_value GSP_NO_CADDY true
    fi
    if [[ -n $node_domain && $no_caddy == no ]]; then
      cat >"$DEPLOY/caddy/sites/node.caddy" <<CADDY
# Node auf demselben Server wie das Panel (angelegt von deploy/install.sh)
$node_domain {
	reverse_proxy 127.0.0.1:8443
	header -Server
}
CADDY
    fi
    if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then
      local port
      for port in 80/tcp 443/tcp ${node_domain:+2022/tcp}; do
        ufw allow "$port" >/dev/null && info "ufw: $port freigegeben"
      done
    fi
  fi

  # ── Starten ──
  local args=(up -d --remove-orphans)
  [[ -z $(env_value GSP_REGISTRY) ]] && args+=(--build)
  [[ $no_caddy == yes ]] && args+=(--scale caddy=0)
  info "Baue und starte das Panel. Beim ersten Mal dauert das einige Minuten …"
  docker compose -f "$DEPLOY/docker-compose.yml" "${args[@]}"

  local panel_port
  panel_port=$(env_value PANEL_PORT)
  panel_port=${panel_port:-3000}
  info "Warte auf das Panel …"
  local ready=no
  for _ in $(seq 1 90); do
    if curl -fsS "http://127.0.0.1:$panel_port/api/health" >/dev/null 2>&1; then
      ready=yes
      break
    fi
    sleep 2
  done
  [[ $ready == yes ]] || fail "Das Panel antwortet nicht. Protokoll: docker compose -f $DEPLOY/docker-compose.yml logs panel migrate"

  # ── Update-Dienst und Daemon-Dateien für die Nodes ──
  info "Richte den Update-Dienst ein und baue den Daemon für die Nodes …"
  "$DEPLOY/update.sh" install

  domain=$(env_value PANEL_DOMAIN)
  local code
  code=$(env_value SETUP_TOKEN)
  cat <<FERTIG

────────────────────────────────────────────────────────────
 Caracal läuft.

 Weiter im Browser:  https://$domain/setup
FERTIG
  if [[ -n $code ]]; then
    printf ' Einrichtungscode:   %s\n' "$code"
  fi
  cat <<FERTIG

 Der Assistent legt das Admin-Konto und die erste Node an und zeigt
 danach einen Befehl, der den Daemon auf der Node installiert.
FERTIG
  if [[ -n $(env_value SETUP_NODE_FQDN) ]]; then
    cat <<FERTIG
 Diese Maschine ist auch die Node: den Befehl einfach hier ausführen.
FERTIG
  fi
  if [[ $no_caddy == yes ]]; then
    cat <<FERTIG
 Ohne Caddy: Den Reverse-Proxy auf 127.0.0.1:$panel_port einrichten
 (docs/BETRIEB.md, „Apache statt Caddy“), sonst ist /setup nicht erreichbar.
FERTIG
  fi
  echo "────────────────────────────────────────────────────────────"
}

# Das Skript kommt oft per Pipe; main läuft erst, wenn bash es vollständig gelesen hat.
main "$@" </dev/null
