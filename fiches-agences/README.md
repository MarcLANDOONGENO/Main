# KangaPlace – Fiches agences partenaires

Application web interne pour inscrire les agences de transport partenaires : une fiche par agence (identité, TVA, contacts, guichets, agents, bus, trajets, colis, versements, activité), les pièces jointes en PDF ou en photo, et un statut de suivi.

- Les fiches sont dans une base SQLite. Les documents sont enregistrés sur le disque du VPS.
- L'accès est protégé par identifiant et mot de passe.
- Une sauvegarde ZIP (base, fiches en JSON et tous les documents) se télécharge chaque soir sur votre ordinateur.

## 1. Installation sur le VPS (Ubuntu ou Debian)

Prérequis : Node.js 20 ou plus récent, nginx, certbot, et un sous-domaine (par exemple `fiches.kangaplace.com`) qui pointe vers le VPS.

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
sudo nano .env
sudo chown kangaplace: .env && sudo chmod 600 .env

# Premier utilisateur (le mot de passe est demandé au clavier)
sudo -u kangaplace npm run ajouter-utilisateur -- marc

# Service
sudo cp deploiement/kangaplace-fiches.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now kangaplace-fiches

# nginx et HTTPS
sudo cp deploiement/nginx-fiches.conf /etc/nginx/sites-available/fiches.kangaplace
sudo nano /etc/nginx/sites-available/fiches.kangaplace   # mettez votre sous-domaine
sudo ln -s /etc/nginx/sites-available/fiches.kangaplace /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d fiches.kangaplace.com
```

Ouvrez ensuite `https://fiches.kangaplace.com` et connectez-vous.

Pour ajouter un collègue ou changer un mot de passe :

```sh
sudo -u kangaplace npm run ajouter-utilisateur -- prenom
```

## 2. Sauvegarde automatique sur votre ordinateur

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

### Restaurer

Arrêtez le service, puis décompressez l'archive. Placez `fiches.sqlite` et le dossier `documents` dans `/var/lib/kangaplace-fiches`, puis redémarrez :

```sh
sudo systemctl stop kangaplace-fiches
sudo unzip -o kangaplace-fiches-AAAA-MM-JJ.zip -d /var/lib/kangaplace-fiches
sudo rm -f /var/lib/kangaplace-fiches/fiches.sqlite-wal /var/lib/kangaplace-fiches/fiches.sqlite-shm
sudo chown -R kangaplace: /var/lib/kangaplace-fiches
sudo systemctl start kangaplace-fiches
```

`fiches.json` contient aussi toutes les fiches en clair, pour les lire sans l'application.

## 3. Sécurité

Les fiches contiennent des données personnelles : numéros de pièce d'identité, téléphones, numéros Mobile Money.

- Gardez `jeton.txt` et `.env` secrets. Le jeton permet de télécharger toute la base. Si vous pensez qu'il a fuité, changez-le dans `.env`, redémarrez le service et mettez la nouvelle valeur dans `jeton.txt`.
- Chiffrez le disque de l'ordinateur qui reçoit les sauvegardes (BitLocker sous Windows, FileVault sur Mac).
- Après 10 essais de mot de passe erronés, la connexion est bloquée 15 minutes pour cette adresse.
- Seuls les PDF, JPEG, PNG et WebP sont acceptés, avec une vérification du contenu réel du fichier.

## 4. Développement

```sh
npm install
npm test                          # test de bout en bout sur une base temporaire
COOKIE_SECURE=false npm start     # http://127.0.0.1:3000
```
