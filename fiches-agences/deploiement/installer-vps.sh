#!/bin/bash
# Installe (ou met à jour) l'application des fiches agences KangaPlace sur le VPS.
# Usage, en root :  bash installer-vps.sh fiches.kangaplace.com
#
# Ce que le script fait, dans l'ordre, et s'arrête à la première erreur :
#   1. vérifie le serveur (systemd, Caddy, port 3000 libre) sans rien modifier ;
#   2. installe git, rsync, fail2ban et Node.js 22 si Node.js manque ou est trop ancien ;
#   3. crée le compte système « kangaplace » et le dossier des données ;
#   4. récupère le code depuis GitHub et installe ses dépendances ;
#   5. crée .env avec des secrets neufs (UNIQUEMENT à la première installation) ;
#   6. installe et démarre le service et la sauvegarde de nuit ;
#   7. AJOUTE le bloc du sous-domaine à la fin du Caddyfile (copie de sécurité,
#      vérification, retour en arrière automatique en cas d'erreur) ;
#   8. installe les règles fail2ban.
# Il ne touche pas aux autres sites de Caddy, à PostgreSQL, à l'application Java ni au pare-feu.
# Relancé plus tard, il met simplement l'application à jour : .env, la clé et les données sont gardés.
set -euo pipefail

DOMAINE="${1:-}"
DEPOT="https://github.com/MarcLANDOONGENO/Main.git"
BRANCHE="${BRANCHE:-claude/fervent-tesla-vf6lqi}"
SRC=/opt/kangaplace-src
APP=/opt/kangaplace-fiches
DATA=/var/lib/kangaplace-fiches
CADDYFILE=/etc/caddy/Caddyfile
PORT=3000

etape() { echo; echo "==> $*"; }
stop()  { echo; echo "ARRÊT : $*" >&2; exit 1; }

# ---------- 1. Vérifications (rien n'est modifié) ----------
etape "Vérifications"
[ "$(id -u)" -eq 0 ] || stop "lancez ce script en root (ou avec sudo)."
grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' <<< "$DOMAINE" \
  || stop "donnez le sous-domaine, par exemple : bash installer-vps.sh fiches.kangaplace.com"
command -v systemctl >/dev/null || stop "systemd introuvable."
command -v apt-get >/dev/null || stop "ce script est prévu pour Debian ou Ubuntu."
command -v caddy >/dev/null && [ -f "$CADDYFILE" ] || stop "Caddy ou $CADDYFILE introuvable."
if grep -Eq ":$PORT\$" <<< "$(ss -H -tln | awk '{print $4}')"; then
  systemctl is-active --quiet kangaplace-fiches || stop "le port $PORT est déjà utilisé par un autre programme."
fi
IP_DNS=$(getent ahostsv4 "$DOMAINE" 2>/dev/null | awk 'NR==1{print $1}' || true)
IP_ICI=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9.]+$' || true)
# Un nom mal saisi (par ex. « fiches.kangaplace.combash » quand deux commandes se collent)
# donnerait un site sans certificat : on s'arrête, sauf si DNS_PLUS_TARD=1 est demandé exprès.
if [ -z "$IP_DNS" ]; then
  [ "${DNS_PLUS_TARD:-0}" = 1 ] || stop "$DOMAINE ne pointe vers aucune adresse. Vérifiez l'orthographe du nom.
  S'il est juste mais que le DNS n'est pas encore créé, relancez avec : DNS_PLUS_TARD=1 bash installer-vps.sh $DOMAINE"
  echo "  ATTENTION : $DOMAINE ne pointe encore vers aucune adresse (DNS_PLUS_TARD=1) ;"
  echo "  Caddy obtiendra le certificat HTTPS tout seul dès que l'enregistrement DNS sera en place."
elif ! grep -qx "$IP_DNS" <<< "$IP_ICI"; then
  [ "${DNS_PLUS_TARD:-0}" = 1 ] || stop "$DOMAINE pointe vers $IP_DNS, qui n'est pas ce serveur ($(echo "$IP_ICI" | tr '\n' ' ')). Corrigez l'enregistrement DNS, ou relancez avec DNS_PLUS_TARD=1."
  echo "  ATTENTION : $DOMAINE pointe vers $IP_DNS, qui n'est pas une adresse de ce serveur (DNS_PLUS_TARD=1)."
else
  echo "  $DOMAINE pointe bien vers ce serveur ($IP_DNS)."
fi
echo "  Vérifications terminées."

# ---------- 2. Paquets et Node.js ----------
etape "Paquets"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# build-essential et python3 : pour compiler la base de données si aucune version toute prête n'existe pour ce système.
apt-get install -y -qq git rsync curl ca-certificates unzip openssl fail2ban build-essential python3 >/dev/null
NODE_MAJ=$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || echo 0)
if [ "${NODE_MAJ:-0}" -lt 20 ]; then
  echo "  Node.js absent ou trop ancien ($(node -v 2>/dev/null || echo aucun)) : installation de Node.js 22 (dépôt officiel NodeSource)."
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh >/dev/null 2>&1
  rm -f /tmp/nodesource_setup.sh
  apt-get install -y -qq nodejs >/dev/null
fi
NODE_BIN=$(command -v node)
echo "  Node.js $(node -v) ($NODE_BIN)"

# ---------- 3. Compte système et dossiers ----------
etape "Compte et dossiers"
id kangaplace >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin kangaplace
mkdir -p "$APP" "$DATA"
chown kangaplace: "$DATA" && chmod 700 "$DATA"
echo "  Compte « kangaplace », données dans $DATA"

# ---------- 4. Code et dépendances ----------
etape "Code (branche $BRANCHE)"
if [ -d "$SRC/.git" ]; then
  git -C "$SRC" fetch -q --depth 1 origin "$BRANCHE"
  git -C "$SRC" checkout -q -B "$BRANCHE" FETCH_HEAD
else
  rm -rf "$SRC"
  git clone -q --depth 1 -b "$BRANCHE" "$DEPOT" "$SRC"
fi
echo "  Version : $(git -C "$SRC" log -1 --format='%h %s')"
rsync -a --delete --exclude .env --exclude node_modules "$SRC/fiches-agences/" "$APP/"
( cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error )
chown -R root:root "$APP"     # le code n'est pas modifiable par le service
chmod -R go-w "$APP"

# ---------- 5. Réglages (.env) ----------
etape "Réglages"
NOUVEAUX_SECRETS=0
if [ -f "$APP/.env" ]; then
  echo "  $APP/.env existe déjà : gardé tel quel (clé de chiffrement inchangée)."
else
  umask 077
  cat > "$APP/.env" <<EOF
PORT=$PORT
DATA_DIR=$DATA
BACKUP_TOKEN=$(openssl rand -hex 32)
CHIFFREMENT_CLE=$(openssl rand -hex 32)
DOUBLE_AUTH=admin
MAX_FILE_MB=10
COOKIE_SECURE=true
SAUVEGARDE_JOURS=30
EOF
  umask 022
  NOUVEAUX_SECRETS=1
fi
chown kangaplace: "$APP/.env" && chmod 600 "$APP/.env"

# ---------- 6. Services ----------
etape "Service et sauvegarde de nuit"
for f in kangaplace-fiches.service kangaplace-fiches-sauvegarde.service kangaplace-fiches-sauvegarde.timer; do
  sed "s#/usr/bin/node#$NODE_BIN#" "$APP/deploiement/$f" > "/etc/systemd/system/$f"
done
systemctl daemon-reload
systemctl enable -q kangaplace-fiches kangaplace-fiches-sauvegarde.timer
systemctl restart kangaplace-fiches
systemctl start kangaplace-fiches-sauvegarde.timer
OK=0
for _ in $(seq 1 20); do
  if curl -fs -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then OK=1; break; fi
  sleep 1
done
if [ "$OK" -ne 1 ]; then
  journalctl -u kangaplace-fiches -n 20 --no-pager
  stop "l'application ne répond pas sur le port $PORT (voir le journal ci-dessus). Caddy n'a pas été modifié."
fi
echo "  Application démarrée sur 127.0.0.1:$PORT"
if systemctl start kangaplace-fiches-sauvegarde; then
  journalctl -u kangaplace-fiches-sauvegarde -n 1 --no-pager -o cat
else
  echo "  ATTENTION : la première sauvegarde de nuit a échoué : journalctl -u kangaplace-fiches-sauvegarde"
fi

# ---------- 7. Caddy ----------
etape "Caddy ($DOMAINE)"
if grep -q "127.0.0.1:$PORT" "$CADDYFILE"; then
  echo "  Le Caddyfile contient déjà le bloc des fiches : non modifié."
  grep -qE "^$(sed 's/\./\\./g' <<< "$DOMAINE") \{" "$CADDYFILE" || echo "  ATTENTION : ce bloc n'est pas au nom de $DOMAINE. Vérifiez : grep -n 'kangaplace' $CADDYFILE"
else
  COPIE="$CADDYFILE.avant-fiches-$(date +%Y%m%d-%H%M%S)"
  cp -p "$CADDYFILE" "$COPIE"
  if id caddy >/dev/null 2>&1; then mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy; fi
  { echo; sed "s/^fiches\.kangaplace\.com {/$DOMAINE {/" "$APP/deploiement/Caddyfile-fiches"; } >> "$CADDYFILE"
  if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/tmp/caddy-validate.log 2>&1; then
    cp -p "$COPIE" "$CADDYFILE"
    tail -5 /tmp/caddy-validate.log
    stop "configuration Caddy refusée : le Caddyfile d'origine a été remis. Votre site n'a pas été touché."
  fi
  if ! systemctl reload caddy; then
    cp -p "$COPIE" "$CADDYFILE"
    systemctl reload caddy || true
    stop "Caddy n'a pas accepté le rechargement : le Caddyfile d'origine a été remis."
  fi
  echo "  Bloc ajouté et Caddy rechargé. Copie de l'ancien Caddyfile : $COPIE"
fi

# ---------- 8. fail2ban ----------
etape "fail2ban"
cp "$APP/deploiement/fail2ban-kangaplace.conf" /etc/fail2ban/filter.d/kangaplace.conf
cp "$APP/deploiement/fail2ban-kangaplace-jail.conf" /etc/fail2ban/jail.d/kangaplace.conf
if systemctl restart fail2ban && sleep 2 && fail2ban-client status kangaplace >/dev/null 2>&1; then
  echo "  Actif : $(fail2ban-client status | sed -n 's/.*Jail list:[[:space:]]*//p')"
else
  echo "  ATTENTION : fail2ban ne démarre pas (non bloquant pour l'application) : journalctl -u fail2ban -n 20"
fi

# ---------- Fin ----------
echo
echo "================================================================"
echo " Installation terminée."
echo "================================================================"
if [ "$NOUVEAUX_SECRETS" -eq 1 ]; then
  echo
  echo " NOTEZ MAINTENANT ces deux secrets HORS du VPS (gestionnaire de mots de passe, papier) :"
  echo
  echo "   Clé de chiffrement : $(grep '^CHIFFREMENT_CLE=' "$APP/.env" | cut -d= -f2)"
  echo "   -> sans elle, les fiches, les documents et les sauvegardes sont perdus."
  echo
  echo "   Jeton de sauvegarde : $(grep '^BACKUP_TOKEN=' "$APP/.env" | cut -d= -f2)"
  echo "   -> à mettre dans jeton.txt sur votre ordinateur (sauvegarde du soir)."
  echo
  echo " Ils ne seront plus affichés. Effacez ensuite l'écran : clear"
fi
echo
echo " Il reste à créer votre compte administrateur (mot de passe demandé au clavier) :"
echo "   cd $APP && sudo -u kangaplace npm run ajouter-utilisateur -- marc admin"
echo
echo " Puis ouvrez https://$DOMAINE ; la double authentification vous sera demandée."
