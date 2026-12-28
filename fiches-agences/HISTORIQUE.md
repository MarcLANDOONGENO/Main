# Historique — Fiches agences partenaires KangaPlace

Ce journal ne contient aucun secret : ni clé de chiffrement, ni jeton, ni mot de passe.
Ces éléments sont notés hors ligne par l'administrateur, et le dépôt GitHub est public.

## 28 décembre 2026

### Application (code, sur GitHub)

| Heure | Modification |
| --- | --- |
| 10:48 | Première version : formulaire des fiches agences, pièces jointes, sauvegarde ZIP téléchargeable, sauvegarde du soir sur l'ordinateur |
| 11:17 | Audit de sécurité du code, durcissement du service systemd, script d'audit du VPS (`deploiement/audit-vps.sh`) |
| 11:31 | Rôles (administrateur, éditeur, lecteur) et chiffrement AES-256-GCM des fiches et des documents |
| 11:48 | Double authentification (application TOTP et 10 codes de secours) |
| 11:54 | Double authentification obligatoire pour les administrateurs seulement (`DOUBLE_AUTH=admin`) |
| 12:26 | Configuration Caddy (serveur web déjà utilisé par le VPS) |
| 12:40 | Sauvegarde de nuit sur le VPS (02 h 30, 30 jours gardés) |
| 12:44 → 13:21 | Script d'installation `deploiement/installer-vps.sh` : outils de compilation pour Debian 13, refus d'un nom de domaine qui ne pointe pas vers le serveur, retour en arrière automatique du Caddyfile |
| 13:42 | Animations : sections, lignes, compteurs, connexion, enregistrement |
| 13:46 | Style et logo de kangaplace.com : couleurs claires et sombres, bus animé, polices du système, plus de Google Fonts |

### Serveur (VPS LWS, Debian 13)

- Sous-domaine **fiches.kangaplace.com** créé chez LWS ; il pointe vers le VPS.
- Installation par `installer-vps.sh` :
  - Node.js 22 ;
  - compte système `kangaplace` ;
  - code dans `/opt/kangaplace-fiches` ;
  - données chiffrées dans `/var/lib/kangaplace-fiches` ;
  - service `kangaplace-fiches`, à l'écoute sur 127.0.0.1:3000 ;
  - minuteur `kangaplace-fiches-sauvegarde.timer`, chaque nuit à 02 h 30 ;
  - fail2ban, avec une prison pour l'application et une pour SSH ;
  - un bloc ajouté à la fin de `/etc/caddy/Caddyfile`.
- Incident : deux commandes collées ensemble ont produit un nom de domaine erroné (« fiches.kangaplace.combash »). Le Caddyfile a été corrigé à la main ; une copie a été gardée dans `/etc/caddy/Caddyfile.avant-correction`. Le script refuse désormais un tel nom.
- Certificat HTTPS obtenu par Caddy. Site en service.
- Mise à jour vers le style KangaPlace : il suffit de relancer `installer-vps.sh fiches.kangaplace.com`, ce qui garde `.env`, la clé et les données.
- Pare-feu vérifié :
  - ufw est actif ;
  - en entrée, tout est refusé sauf 22, 80 et 443 en TCP, en IPv4 et en IPv6 ;
  - le port 443/udp (HTTP/3) reste fermé, par choix ;
  - le pare-feu LWS est également actif devant le serveur.
- Rien n'a été modifié pour le site principal, l'application Java (8080) et PostgreSQL. Ces deux derniers n'écoutent que sur le serveur lui-même.

### Ordinateurs

- Bureau (Linux) :
  - sauvegarde des fiches en place dans `~/KangaPlace-sauvegarde` ;
  - test réussi ;
  - programmée chaque jour à 18 h 30 (cron) ;
  - copies dans `~/Documents/KangaPlace/Sauvegardes fiches`, 60 jours gardés.

### Reste à faire

- [ ] Bureau : vérifier que le service cron est actif (`systemctl is-active cron`).
- [ ] Maison (Windows) : installer la sauvegarde des fiches (`sauvegarde/installer-windows.ps1`, avec le jeton de 64 caractères).
- [ ] Sauvegarde du soir des **réservations** (base PostgreSQL du site principal) sur les deux ordinateurs, chiffrée, avec une liste lisible des réservations à venir en cas de panne.
- [ ] Connexion SSH par clé et compte personnel, à la place du mot de passe root.
