#!/usr/bin/env bash
# Sichert die Panel-Datenbank einmal täglich (Stunde BACKUP_HOUR, Zeitzone des Containers: UTC)
# nach /backups/gsp-JJJJ-MM-TT_HHMMSS.sql.gz und löscht Sicherungen älter als BACKUP_KEEP_DAYS Tage.
# Beim Start wird sofort gesichert, wenn es heute noch keine Sicherung gibt.
#   backup.sh       Dauerbetrieb (Container-Einstiegspunkt)
#   backup.sh now   einmal sichern und beenden
set -euo pipefail

: "${MARIADB_HOST:?}" "${MARIADB_PASSWORD:?}"
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
HOUR=${BACKUP_HOUR:-4}
TARGET=/backups

[[ $KEEP_DAYS =~ ^[0-9]+$ && $KEEP_DAYS -ge 1 ]] || { echo "BACKUP_KEEP_DAYS muss eine Zahl ≥ 1 sein" >&2; exit 1; }
[[ $HOUR =~ ^[0-9]+$ && $HOUR -le 23 ]] || { echo "BACKUP_HOUR muss 0–23 sein" >&2; exit 1; }

backup() {
  local name partial status=0
  name="$TARGET/gsp-$(date -u +%Y-%m-%d_%H%M%S).sql.gz"
  partial="$name.partial"
  # --single-transaction: konsistent ohne Tabellen zu sperren (InnoDB)
  if MYSQL_PWD="$MARIADB_PASSWORD" mariadb-dump --host="$MARIADB_HOST" --user=root \
    --single-transaction --routines --triggers --databases gsp | gzip -6 >"$partial"; then
    mv "$partial" "$name"
    chmod 600 "$name"
    echo "$(date -u +%FT%TZ) Sicherung geschrieben: $(basename "$name") ($(du -h "$name" | cut -f1))"
  else
    rm -f "$partial"
    echo "$(date -u +%FT%TZ) Sicherung fehlgeschlagen" >&2
    status=1
  fi
  find "$TARGET" -maxdepth 1 -name 'gsp-*.sql.gz' -mtime +"$KEEP_DAYS" -print -delete
  return "$status"
}

mkdir -p "$TARGET"
if [[ ${1:-} == now ]]; then
  backup
  exit
fi
# Fehlgeschlagene Läufe beenden den Dienst nicht; der nächste Versuch folgt zur nächsten Sicherungszeit.
if ! compgen -G "$TARGET/gsp-$(date -u +%Y-%m-%d)_*.sql.gz" >/dev/null; then
  backup || true
fi
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${HOUR}:00" +%s)
  ((next > now)) || next=$(date -u -d "tomorrow ${HOUR}:00" +%s)
  sleep $((next - now))
  backup || true
done
