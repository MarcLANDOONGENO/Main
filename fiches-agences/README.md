# KangaPlace – Fiches agences partenaires

Application web interne pour inscrire les agences de transport partenaires : une fiche par agence (identité, TVA, contacts, guichets, agents, bus, trajets, colis, versements, activité), les pièces jointes en PDF ou en photo, et un statut de suivi.

- Les fiches sont dans une base SQLite. Les documents sont enregistrés sur le disque du VPS.
- Fiches et documents sont **chiffrés** (AES-256-GCM) avant d'être écrits sur le disque.
- L'accès est protégé par mot de passe. Les administrateurs ont en plus une **double authentification** obligatoire : un code à 6 chiffres d'une application sur téléphone (voir plus bas). Les éditeurs et lecteurs peuvent l'activer s'ils le souhaitent.
- Trois rôles :

| Rôle | Peut |
| --- | --- |
| Administrateur | Tout : supprimer des fiches et des pièces, gérer les comptes, télécharger la sauvegarde |
| Éditeur | Créer et modifier les fiches, joindre des pièces, retirer les pièces qu'il a ajoutées |
| Lecteur | Consulter les fiches et les pièces |

- Une sauvegarde ZIP (base, fiches en JSON et tous les documents) se télécharge chaque soir sur votre ordinateur.

## 1. Installation sur le VPS (Ubuntu ou Debian)

### Installation rapide (recommandée)

En root, sur le VPS :

```sh
curl -fsSL -o installer-vps.sh https://raw.githubusercontent.com/MarcLANDOONGENO/Main/claude/fervent-tesla-vf6lqi/fiches-agences/deploiement/installer-vps.sh
less installer-vps.sh                        # lisez-le avant de le lancer
bash installer-vps.sh fiches.kangaplace.com  # votre sous-domaine
```

Le script :
- vérifie le serveur avant d'agir ;
- installe ce qui manque et l'application, avec la sauvegarde de nuit et fail2ban ;
- ajoute le bloc Caddy, avec retour en arrière automatique si Caddy le refuse ;
- affiche **une seule fois** la clé de chiffrement et le jeton de sauvegarde, à noter hors du VPS.

Relancé plus tard, il met l'application à jour sans toucher à `.env` ni aux données.

### Installation pas à pas (ce que fait le script)

Prérequis : Node.js 20 ou plus récent, un serveur web (**Caddy**, déjà en place sur le VPS KangaPlace, ou nginx), et un sous-domaine (par exemple `fiches.kangaplace.com`) qui pointe vers le VPS.

```sh
# Compte système dédié et dossiers
sudo useradd --system --home /opt/kangaplace-fiches --shell /usr/sbin/nologin kangaplace
sudo mkdir -p /opt/kangaplace-fiches /var/lib/kangaplace-fiches
sudo chown kangaplace: /var/lib/kangaplace-fiches && sudo chmod 700 /var/lib/kangaplace-fiches

# Code (copiez le dossier fiches-agences dans /opt/kangaplace-fiches)
cd /opt/kangaplace-fiches
sudo npm ci --omit=dev

# Réglages
sudo cp .env.example .env
openssl rand -hex 32          # copiez le résultat dans BACKUP_TOKEN du fichier .env
openssl rand -hex 32          # une deuxième fois : copiez le résultat dans CHIFFREMENT_CLE
                              # et gardez une copie de cette clé HORS du VPS (voir plus bas)
sudo nano .env
sudo chown kangaplace: .env && sudo chmod 600 .env

# Premier utilisateur, administrateur (le mot de passe est demandé au clavier)
sudo -u kangaplace npm run ajouter-utilisateur -- marc admin

# Service, et sauvegarde de nuit sur le VPS
which node            # doit afficher /usr/bin/node ; sinon, mettez le bon chemin dans les deux fichiers .service
sudo cp deploiement/kangaplace-fiches.service deploiement/kangaplace-fiches-sauvegarde.service deploiement/kangaplace-fiches-sauvegarde.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kangaplace-fiches kangaplace-fiches-sauvegarde.timer
sudo systemctl start kangaplace-fiches-sauvegarde     # première sauvegarde tout de suite, pour vérifier
sudo journalctl -u kangaplace-fiches-sauvegarde -n 5  # doit afficher « Sauvegarde de nuit : … »

# Serveur web et HTTPS : avec Caddy (cas du VPS KangaPlace)
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.avant-fiches          # copie de sécurité
cat deploiement/Caddyfile-fiches | sudo tee -a /etc/caddy/Caddyfile     # ajoute le bloc à la fin
sudo nano /etc/caddy/Caddyfile                                          # mettez votre sous-domaine
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
# Caddy obtient le certificat HTTPS tout seul : pas de certbot.

# OU, seulement si le serveur utilise nginx (n'installez pas nginx à côté de Caddy) :
sudo cp deploiement/nginx-fiches.conf /etc/nginx/sites-available/fiches.kangaplace
sudo nano /etc/nginx/sites-available/fiches.kangaplace   # mettez votre sous-domaine
sudo ln -s /etc/nginx/sites-available/fiches.kangaplace /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d fiches.kangaplace.com
```

Ouvrez ensuite `https://fiches.kangaplace.com` et connectez-vous.

Pour ajouter un collègue, changer son rôle ou son mot de passe : connectez-vous en administrateur, la rubrique **Comptes** est sous la liste des fiches. On peut aussi le faire sur le VPS :

```sh
sudo -u kangaplace npm run ajouter-utilisateur -- prenom editeur    # ou admin, ou lecteur
```

Les comptes créés avant l'ajout des rôles deviennent administrateurs. Changez leur rôle dans **Comptes** si besoin.

### La double authentification

Elle est obligatoire pour les **administrateurs** (réglage `DOUBLE_AUTH=admin` dans `.env`, par défaut). À sa première connexion, un administrateur doit la mettre en place avant de voir les fiches. Un compte qui devient administrateur doit la mettre en place aussitôt. Les éditeurs et les lecteurs se connectent avec leur seul mot de passe, mais peuvent l'activer dans **Ma sécurité**. Pour l'exiger de tous, mettez `DOUBLE_AUTH=tous`.

Mise en place :

1. Installer sur le téléphone Google Authenticator, Microsoft Authenticator ou Aegis.
2. Scanner le QR code affiché, puis taper le code à 6 chiffres.
3. Noter sur papier les **10 codes de secours**. Chacun permet une connexion si le téléphone est perdu ou en panne.

Ensuite, chaque connexion demande le mot de passe puis le code de l'application. Le bouton **Ma sécurité** permet de générer de nouveaux codes de secours ou de changer de téléphone.

**Téléphone perdu :**
- **Un collègue :** dans **Comptes**, l'administrateur clique « Retirer la 2FA ». Le collègue la remettra à sa prochaine connexion.
- **Vous, administrateur, sans téléphone ni code de secours :** sur le VPS, lancez `sudo -u kangaplace npm run reinitialiser-2fa -- marc`.

L'heure du téléphone doit être réglée en automatique, sinon les codes sont refusés.

### La clé de chiffrement

Au premier démarrage avec la clé, les fiches et les documents déjà enregistrés sont chiffrés automatiquement.

**Sans cette clé, rien n'est récupérable : ni le VPS, ni les sauvegardes.** Gardez-en au moins deux copies hors du VPS : un gestionnaire de mots de passe, et une copie papier dans un lieu sûr. Ne la mettez jamais dans un e-mail, un message WhatsApp ou à côté des sauvegardes.

Ne changez pas la clé dans `.env` : les données existantes deviendraient illisibles.

## 2. Sauvegardes

Il y a deux sauvegardes, qui se complètent :

| | Sauvegarde de nuit, sur le VPS | Sauvegarde du soir, sur votre ordinateur |
| --- | --- | --- |
| Quand | Chaque nuit vers 2 h 30, heure du serveur | Chaque jour à 18 h 30 |
| Où | `/var/lib/kangaplace-fiches/sauvegardes` | `Documents\KangaPlace\Sauvegardes fiches` |
| Combien de temps | 30 jours, et toujours au moins les 3 dernières | 60 jours |
| Sert à | Revenir en arrière vite : fiche supprimée par erreur, mauvaise manipulation | Tout récupérer si le VPS est perdu ou piraté |

Les deux sont chiffrées de la même façon et se restaurent de la même façon (voir « Restaurer »).

### Sauvegarde de nuit, sur le VPS

Elle est lancée par le minuteur `kangaplace-fiches-sauvegarde.timer`. Si le VPS était éteint à 2 h 30, elle se fait à son redémarrage.
- **Durée de conservation :** réglez `SAUVEGARDE_JOURS` dans `.env`.
- **Disque presque plein :** elle ne se fait pas, et les anciennes sont gardées intactes.
- **Suivi :** un administrateur voit la date de la dernière dans l'application, à côté du bouton de téléchargement. Une alerte s'affiche si elle date de plus de 36 heures.

```sh
sudo systemctl list-timers kangaplace-fiches-sauvegarde.timer   # prochaine exécution
sudo journalctl -u kangaplace-fiches-sauvegarde -n 20           # résultats des dernières nuits
sudo ls -lh /var/lib/kangaplace-fiches/sauvegardes              # archives conservées
```

### Sauvegarde du soir, sur votre ordinateur

Chaque jour à 18 h 30, l'ordinateur télécharge `kangaplace-fiches-AAAA-MM-JJ.zip`. Si l'ordinateur est éteint à cette heure, la sauvegarde se fait dès qu'il est rallumé et connecté. Les archives de plus de 60 jours sont effacées. Chaque essai, réussi ou non, est noté dans `journal.txt`.

### Windows

1. Copiez le dossier `sauvegarde` sur l'ordinateur, par exemple dans `Documents\KangaPlace\outils`.
2. Créez à côté des scripts un fichier `jeton.txt` qui contient seulement la valeur de `BACKUP_TOKEN`.
3. Ouvrez `sauvegarde-windows.ps1` avec le Bloc-notes et mettez votre adresse à la ligne `$Serveur`.
4. Dans PowerShell, lancez une seule fois :
   ```powershell
   powershell -ExecutionPolicy Bypass -File installer-windows.ps1
   ```
   La tâche « KangaPlace - sauvegarde fiches » est créée et une première sauvegarde est lancée tout de suite.

Les archives arrivent dans `Documents\KangaPlace\Sauvegardes fiches`.

### Mac ou Linux

Mettez `jeton.txt` à côté de `sauvegarde-mac-linux.sh`, renseignez `SERVEUR` dans le script, puis ajoutez avec `crontab -e` :

```
30 18 * * * /chemin/vers/sauvegarde-mac-linux.sh
```

### Lire une sauvegarde sur votre ordinateur

L'archive est entièrement chiffrée : la voler ne sert à rien sans la clé. Pour la lire, il faut Node.js sur l'ordinateur (https://nodejs.org) :

1. Décompressez l'archive (clic droit > Extraire tout).
2. Lancez, dans le dossier `sauvegarde` :
   ```
   node dechiffrer-sauvegarde.js "C:\chemin\archive-decompressee" "C:\chemin\en-clair"
   ```
   La clé est demandée au clavier.
3. Vous obtenez `fiches.json` et un dossier par agence avec ses pièces. Ce dossier est en clair : effacez-le quand vous avez fini.

### Restaurer

Arrêtez le service, puis décompressez l'archive. Placez `fiches.sqlite` et le dossier `documents` dans `/var/lib/kangaplace-fiches`, puis redémarrez. Le fichier `.env` doit contenir **la même** `CHIFFREMENT_CLE`.

Faites d'abord une sauvegarde de l'état actuel, pour pouvoir annuler la restauration. Par exemple, pour revenir à la sauvegarde de nuit du 27 décembre :

```sh
sudo systemctl start kangaplace-fiches-sauvegarde       # copie de l'état actuel, au cas où
sudo systemctl stop kangaplace-fiches
cd /var/lib/kangaplace-fiches/sauvegardes                # ou le dossier où vous avez copié l'archive
sudo cp kangaplace-fiches-2026-12-27.zip /tmp/restaurer.zip
cd /
sudo unzip -o /tmp/restaurer.zip -x index.kpe LISEZ-MOI.txt -d /var/lib/kangaplace-fiches && sudo rm /tmp/restaurer.zip
sudo rm -f /var/lib/kangaplace-fiches/fiches.sqlite-wal /var/lib/kangaplace-fiches/fiches.sqlite-shm
sudo chown -R kangaplace: /var/lib/kangaplace-fiches
sudo systemctl start kangaplace-fiches
```

Les fichiers `index.kpe` et `LISEZ-MOI.txt` de l'archive servent seulement à la lecture sur ordinateur.

## 3. Sécurité

Lisez `SECURITE.md` : résultat de l'audit, réglages du pare-feu et de SSH, fail2ban, et le script `deploiement/audit-vps.sh` à lancer sur le VPS. En bref :

- Gardez `jeton.txt`, `.env` et la clé de chiffrement secrets. Le jeton permet de télécharger toute la base. Si vous pensez qu'il a fuité, changez-le dans `.env`, redémarrez le service et mettez la nouvelle valeur dans `jeton.txt`.
- Chiffrez le disque de l'ordinateur qui reçoit les sauvegardes (BitLocker sous Windows, FileVault sur Mac).
- N'ouvrez jamais le port 3000 dans le pare-feu.

## 4. Développement

```sh
npm install
npm test                          # test de bout en bout sur une base temporaire
COOKIE_SECURE=false npm start     # http://127.0.0.1:3000
```
