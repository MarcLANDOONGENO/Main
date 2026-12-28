#!/bin/bash
# Audit de sécurité du VPS KangaPlace. Ce script NE MODIFIE RIEN : il lit la configuration et affiche un rapport.
# Usage : sudo bash audit-vps.sh | tee audit-$(date +%F).txt
# Le rapport ne contient ni mot de passe ni jeton.

APP_DIR=/opt/kangaplace-fiches
DATA_DIR=/var/lib/kangaplace-fiches
SERVICE=kangaplace-fiches
OK=0; ALERTE=0; ATTENTION=0

ok()   { echo "  [OK]        $*"; OK=$((OK+1)); }
warn() { echo "  [ATTENTION] $*"; ATTENTION=$((ATTENTION+1)); }
bad()  { echo "  [ALERTE]    $*"; ALERTE=$((ALERTE+1)); }
titre(){ echo; echo "== $* =="; }

[ "$(id -u)" -eq 0 ] || { echo "Lancez ce script avec sudo."; exit 1; }
echo "Audit du $(date '+%F %T') sur $(hostname) — $(. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME")"

titre "Système et mises à jour"
if command -v apt-get >/dev/null; then
  N=$(apt-get -s upgrade 2>/dev/null | grep -c '^Inst')
  S=$(apt-get -s upgrade 2>/dev/null | grep '^Inst' | grep -ci security)
  if [ "$S" -gt 0 ]; then bad "$S mises à jour de sécurité en attente ($N au total) : sudo apt update && sudo apt upgrade"
  elif [ "$N" -gt 0 ]; then warn "$N mises à jour en attente"
  else ok "Système à jour (selon le dernier apt update)"; fi
  if dpkg -l unattended-upgrades 2>/dev/null | grep -q '^ii'; then ok "Mises à jour de sécurité automatiques installées"
  else warn "unattended-upgrades absent : sudo apt install unattended-upgrades"; fi
fi
[ -f /var/run/reboot-required ] && warn "Redémarrage nécessaire pour appliquer des mises à jour du noyau"

titre "Pare-feu"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ok "ufw actif"
  ufw status verbose | grep -q "Default: deny (incoming)" && ok "Entrant refusé par défaut" || bad "La politique entrante par défaut n'est pas « deny »"
  ufw status | grep -Eq '^(3000|3000/tcp)\b' && bad "Le port 3000 de l'application est ouvert au public : sudo ufw delete allow 3000"
  echo "  Règles :"; ufw status | sed -n '/^--/,$p' | sed 's/^/    /'
elif command -v nft >/dev/null && nft list ruleset 2>/dev/null | grep -q 'hook input'; then
  warn "Pas d'ufw actif, mais des règles nftables existent : vérifiez-les à la main (nft list ruleset)"
elif iptables -S INPUT 2>/dev/null | grep -q -- '-P INPUT DROP'; then
  warn "Pas d'ufw, mais iptables refuse l'entrant par défaut : vérifiez les règles (iptables -S)"
else
  bad "Aucun pare-feu actif"
fi
echo "  Pensez aussi au pare-feu du fournisseur (panneau de l'hébergeur), qui s'ajoute à celui-ci."

titre "Ports ouverts sur Internet"
ss -H -tlnp 2>/dev/null | while read -r _ _ _ addr _ proc; do
  port=${addr##*:}; ip=${addr%:*}
  p=$(echo "$proc" | sed -n 's/.*(("\([^"]*\)".*/\1/p')
  case "$ip" in
    127.*|"[::1]"|localhost) continue ;;
  esac
  case "$port" in
    22|80|443) echo "  [info]      port $port ouvert ($p)" ;;
    *) echo "  [ATTENTION] port $port ouvert sur $ip ($p) : est-il nécessaire ?" ;;
  esac
done
ss -H -tln | awk '{print $4}' | grep -Eq '(^|[^0-9.])(0\.0\.0\.0|\*|\[::\]):3000$' && bad "L'application écoute sur toutes les interfaces au lieu de 127.0.0.1" || ok "L'application n'écoute pas publiquement sur le port 3000"

titre "SSH"
SSHD=$(sshd -T 2>/dev/null)
if [ -n "$SSHD" ]; then
  v(){ echo "$SSHD" | awk -v k="$1" '$1==k{print $2; exit}'; }
  [ "$(v permitrootlogin)" = "no" ] && ok "Connexion root interdite" || bad "PermitRootLogin = $(v permitrootlogin) : mettez « no »"
  [ "$(v passwordauthentication)" = "no" ] && ok "Mots de passe SSH désactivés (clés seulement)" || bad "PasswordAuthentication = yes : passez aux clés SSH puis mettez « no »"
  [ "$(v kbdinteractiveauthentication)" = "no" ] || warn "KbdInteractiveAuthentication n'est pas à « no »"
  [ "$(v maxauthtries)" -le 4 ] 2>/dev/null && ok "MaxAuthTries = $(v maxauthtries)" || warn "MaxAuthTries = $(v maxauthtries) (conseillé : 3)"
  [ "$(v x11forwarding)" = "no" ] && ok "X11Forwarding désactivé" || warn "X11Forwarding activé"
  echo "  Port SSH : $(v port)"
else
  warn "Impossible de lire la configuration SSH (sshd -T)"
fi
for h in /root /home/*; do
  f="$h/.ssh/authorized_keys"
  [ -f "$f" ] && echo "  [info]      $(grep -c . "$f") clé(s) autorisée(s) dans $f"
done

titre "Protection contre les attaques par force brute"
if systemctl is-active --quiet fail2ban; then
  ok "fail2ban actif"
  fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:/  Prisons :/p'
else
  warn "fail2ban non actif : sudo apt install fail2ban"
fi

titre "Comptes"
U=$(awk -F: '$3==0{print $1}' /etc/passwd | grep -vx root)
[ -z "$U" ] && ok "Aucun autre compte que root avec l'UID 0" || bad "Comptes avec les droits root : $U"
E=$(awk -F: '($2==""){print $1}' /etc/shadow)
[ -z "$E" ] && ok "Aucun compte sans mot de passe" || bad "Comptes sans mot de passe : $E"
echo "  Membres de sudo : $(getent group sudo | cut -d: -f4)"

titre "Application KangaPlace"
if systemctl is-active --quiet "$SERVICE"; then ok "Service $SERVICE actif"; else bad "Service $SERVICE arrêté"; fi
if systemctl cat "$SERVICE" >/dev/null 2>&1; then
  U=$(systemctl show -p User --value "$SERVICE" 2>/dev/null)
  [ -n "$U" ] && [ "$U" != "root" ] && ok "Le service tourne sous le compte « $U »" || bad "Le service tourne en root"
fi
if command -v systemd-analyze >/dev/null; then
  echo "  Exposition systemd : $(systemd-analyze security "$SERVICE" 2>/dev/null | tail -1)"
fi
NV=$(node -v 2>/dev/null | tr -d v | cut -d. -f1)
[ -n "$NV" ] && { [ "$NV" -ge 20 ] && ok "Node.js $(node -v)" || bad "Node.js $(node -v) trop ancien (20 ou plus)"; }
if [ -f "$APP_DIR/.env" ]; then
  P=$(stat -c %a "$APP_DIR/.env")
  [ "$P" = "600" ] || [ "$P" = "400" ] && ok ".env protégé ($P)" || bad ".env lisible par d'autres ($P) : sudo chmod 600 $APP_DIR/.env"
  T=$(grep -E '^BACKUP_TOKEN=' "$APP_DIR/.env" | cut -d= -f2- | tr -d '"'"'"' ')
  [ ${#T} -ge 32 ] && ok "Jeton de sauvegarde défini (${#T} caractères)" || bad "BACKUP_TOKEN absent ou trop court"
  grep -Eq '^COOKIE_SECURE=false' "$APP_DIR/.env" && bad "COOKIE_SECURE=false en production"
  K=$(grep -E '^CHIFFREMENT_CLE=' "$APP_DIR/.env" | cut -d= -f2- | tr -d '"'"'"' ')
  grep -Eq '^DOUBLE_AUTH=facultatif' "$APP_DIR/.env" && bad "Double authentification facultative, même pour les administrateurs : mettez DOUBLE_AUTH=admin ou tous"
  [ ${#K} -eq 64 ] && ok "Clé de chiffrement définie (sa valeur n'est pas affichée)" || bad "CHIFFREMENT_CLE absente ou invalide"
else
  bad "$APP_DIR/.env introuvable"
fi
if [ -d "$DATA_DIR" ]; then
  P=$(stat -c %a "$DATA_DIR")
  [ "$P" = "700" ] && ok "Dossier des données protégé (700)" || bad "Dossier des données en $P : sudo chmod 700 $DATA_DIR"
  W=$(find "$DATA_DIR" -perm -o+r 2>/dev/null | head -3)
  [ -z "$W" ] && ok "Aucun fichier de données lisible par tous" || warn "Fichiers lisibles par tous, par ex. : $W"
  C=0; while IFS= read -r -d '' f; do [ "$(head -c 4 "$f")" = "KPE1" ] || C=$((C+1)); done < <(find "$DATA_DIR/documents" -type f -print0 2>/dev/null)
  [ "$C" -eq 0 ] && ok "Tous les documents sont chiffrés" || bad "$C fichier(s) non chiffré(s) dans $DATA_DIR/documents"
  if systemctl is-enabled --quiet kangaplace-fiches-sauvegarde.timer 2>/dev/null; then ok "Sauvegarde de nuit planifiée"
  else bad "Sauvegarde de nuit non planifiée : sudo systemctl enable --now kangaplace-fiches-sauvegarde.timer"; fi
  DERN=$(ls -t "$DATA_DIR"/sauvegardes/kangaplace-fiches-*.zip 2>/dev/null | head -1)
  if [ -z "$DERN" ]; then bad "Aucune sauvegarde de nuit dans $DATA_DIR/sauvegardes"
  else
    AGE=$(( ( $(date +%s) - $(stat -c %Y "$DERN") ) / 3600 ))
    [ "$AGE" -le 36 ] && ok "Dernière sauvegarde de nuit : il y a $AGE h ($(du -h "$DERN" | cut -f1))" || bad "Dernière sauvegarde de nuit vieille de $AGE h"
  fi
  echo "  Taille des données : $(du -sh "$DATA_DIR" | cut -f1) — espace libre : $(df -h "$DATA_DIR" | awk 'NR==2{print $4}')"
fi
[ -d "$APP_DIR/.git" ] && warn "Un dossier .git est dans $APP_DIR (nginx le bloque, mais mieux vaut ne pas l'y laisser)"
if [ -d "$APP_DIR" ] && command -v npm >/dev/null; then
  A=$(cd "$APP_DIR" && npm audit --omit=dev 2>/dev/null | tail -1)
  echo "  npm audit : $A"
fi

titre "Web et HTTPS"
if command -v caddy >/dev/null; then
  systemctl is-active --quiet caddy && ok "Caddy actif" || bad "Caddy arrêté"
  caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 && ok "Configuration Caddy valide" || bad "Configuration Caddy invalide (caddy validate --config /etc/caddy/Caddyfile)"
  grep -q '127.0.0.1:3000' /etc/caddy/Caddyfile 2>/dev/null && ok "Bloc des fiches présent dans le Caddyfile" || warn "Bloc des fiches absent du Caddyfile"
  ss -H -tln | awk '{print $4}' | grep -Eq '(0\.0\.0\.0|\*|\[::\]):2019$' && bad "L'administration de Caddy (2019) est ouverte au public"
fi
if command -v nginx >/dev/null; then
  nginx -t >/dev/null 2>&1 && ok "Configuration nginx valide" || bad "Configuration nginx invalide (nginx -t)"
  nginx -T 2>/dev/null | grep -Eq '^[[:space:]]*server_tokens[[:space:]]+off' && ok "Version de nginx masquée" || warn "server_tokens off absent"
  nginx -T 2>/dev/null | grep -q 'kp_connexion' && ok "Limitation des essais de connexion active dans nginx" || warn "Pas de limitation nginx sur /api/connexion"
fi
for c in /etc/letsencrypt/live/*/cert.pem; do
  [ -f "$c" ] || continue
  d=$(basename "$(dirname "$c")")
  fin=$(openssl x509 -enddate -noout -in "$c" | cut -d= -f2)
  j=$(( ( $(date -d "$fin" +%s) - $(date +%s) ) / 86400 ))
  [ "$j" -gt 14 ] && ok "Certificat $d valide encore $j jours" || bad "Certificat $d expire dans $j jours"
done
if command -v caddy >/dev/null; then ok "Certificats renouvelés automatiquement par Caddy"
else systemctl list-timers 2>/dev/null | grep -q certbot && ok "Renouvellement automatique des certificats planifié" || warn "Pas de minuteur certbot trouvé"; fi

titre "Journal de l'application (dernières 24 h)"
R=$(journalctl -u "$SERVICE" --since "24 hours ago" 2>/dev/null | grep -c 'connexion refusée')
B=$(journalctl -u "$SERVICE" --since "24 hours ago" 2>/dev/null | grep -c 'connexion bloquée')
S=$(journalctl -u "$SERVICE" --since "24 hours ago" 2>/dev/null | grep -c 'sauvegarde refusée')
echo "  Connexions refusées : $R — blocages : $B — sauvegardes refusées : $S"
[ "$B" -gt 0 ] && warn "Des blocages ont eu lieu : quelqu'un a essayé des mots de passe"
[ "$S" -gt 0 ] && bad "Des téléchargements de sauvegarde ont été refusés : vérifiez que le jeton n'a pas fuité"

echo
echo "Résumé : $OK OK, $ATTENTION à surveiller, $ALERTE alerte(s)."
