#!/bin/sh
# Sauvegarde quotidienne des fiches agences KangaPlace (Mac ou Linux).
# Planification (18 h 30 chaque jour) : crontab -e, puis ajoutez la ligne :
#   30 18 * * * /chemin/vers/sauvegarde-mac-linux.sh
SERVEUR="https://fiches.kangaplace.com"
DOSSIER="$HOME/Documents/KangaPlace/Sauvegardes fiches"
GARDER_JOURS=60

ICI="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$DOSSIER"
JETON="$(tr -d ' \r\n' < "$ICI/jeton.txt")" || exit 1
CIBLE="$DOSSIER/kangaplace-fiches-$(date +%F).zip"
if curl -fsS --max-time 600 -H "Authorization: Bearer $JETON" -o "$CIBLE.part" "$SERVEUR/api/sauvegarde"; then
  mv "$CIBLE.part" "$CIBLE"
  echo "$(date '+%F %T')  OK  $(basename "$CIBLE")" >> "$DOSSIER/journal.txt"
  find "$DOSSIER" -name 'kangaplace-fiches-*.zip' -mtime +"$GARDER_JOURS" -delete
else
  rm -f "$CIBLE.part"
  echo "$(date '+%F %T')  ECHEC" >> "$DOSSIER/journal.txt"
  exit 1
fi
