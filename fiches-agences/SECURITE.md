# Audit de sécurité – Fiches agences KangaPlace

Audit du 28 décembre 2026, sur le code de l'application et les fichiers de déploiement. Le VPS lui-même n'a pas pu être examiné : lancez `deploiement/audit-vps.sh` dessus (partie 3).

## 1. Ce qui a été corrigé dans le code

| Problème trouvé | Risque | Correction |
| --- | --- | --- |
| Une dépendance indirecte (minimatch, utilisée pour créer l'archive ZIP) avait 3 failles connues de gravité moyenne | Blocage du serveur | Version corrigée imposée : `npm audit` ne signale plus rien |
| Le blocage après 10 essais ne comptait que l'adresse IP | Essais de mots de passe depuis plusieurs adresses | Compteur aussi par identifiant ; les compteurs expirés sont effacés pour ne pas saturer la mémoire |
| Réponse plus rapide quand l'identifiant n'existe pas | Deviner qui a un compte | Même calcul dans tous les cas |
| Vérification du mot de passe synchrone | Serveur figé pendant chaque essai | Vérification asynchrone |
| Scripts écrits dans la page | Une faille d'injection de script aurait été exploitable | Script dans un fichier séparé ; la politique de sécurité du navigateur refuse tout script injecté |
| Les documents joints s'ouvraient avec les droits de la page | Un PDF piégé pouvait agir avec votre session | Documents ouverts dans un bac à sable sans script |
| Pièces jointes possibles pour une fiche inexistante | Fichiers orphelins | Refusé tant que la fiche n'est pas enregistrée |
| Une en-tête Origin malformée provoquait une erreur interne | Messages d'erreur techniques | Refus propre ; erreurs jamais détaillées au navigateur |
| Cookie de session simple | Vol ou injection de cookie depuis un sous-domaine | Cookie `__Host-` : HTTPS obligatoire, domaine exact |
| Jeton de sauvegarde court accepté | Jeton devinable | 32 caractères au minimum, sinon la sauvegarde par jeton est désactivée |
| Plusieurs sauvegardes possibles en même temps | Saturation du serveur | Une seule à la fois |
| Aucune trace des échecs | Attaque invisible | Échecs de connexion et de sauvegarde journalisés, avec l'adresse IP ; fail2ban les bannit |
| Pas de HSTS, Permissions-Policy, ni de règle de cache | Rétrogradation en HTTP ; données gardées en cache | En-têtes ajoutés ; les réponses de l'API ne sont jamais mises en cache |

Points déjà en place et vérifiés : mots de passe hachés (bcrypt), jetons de session stockés hachés, cookie inaccessible au JavaScript et limité au même site, refus des écritures venant d'un autre site, types de fichiers contrôlés sur leur contenu réel, écoute sur 127.0.0.1 seulement, aucune donnée insérée dans la page sans échappement.

Le test automatique (`npm test`) couvre ces protections : blocage après 10 essais, origine refusée, faux PDF refusé, document isolé, absence de cache, sauvegarde refusée sans le bon jeton.

## 2. Rôles et chiffrement (ajoutés après l'audit)

- **Trois rôles.** Administrateur : tout. Éditeur : créer et modifier les fiches, joindre des pièces, retirer celles qu'il a ajoutées. Lecteur : consulter. Le serveur vérifie le rôle à chaque action ; la page masque seulement les boutons. Il reste toujours au moins un administrateur, et personne ne peut supprimer son propre compte. Les créations, changements de rôle et suppressions de comptes sont journalisés.
- **Chiffrement AES-256-GCM** des fiches dans la base et de chaque document sur le disque. Un document arrivé sur le serveur reste en mémoire jusqu'à ce qu'il soit chiffré : il n'est jamais écrit en clair. Chaque contenu chiffré est lié à sa fiche ou à son document : un fichier échangé ou modifié est refusé.
- **Sauvegarde de nuit sur le VPS** (minuteur systemd, 2 h 30) : archive chiffrée identique à celle téléchargée, lisible par le seul service, conservée 30 jours (toujours au moins les 3 dernières). Elle ne se fait pas si le disque risque d'être plein. Testée pendant que le serveur tourne. Elle ne protège pas d'une perte du VPS : c'est le rôle de la copie sur l'ordinateur.
- **Sauvegardes chiffrées** : l'archive ZIP ne contient plus rien en clair. `sauvegarde/dechiffrer-sauvegarde.js` la remet en clair sur votre ordinateur, avec la clé.
- **Données existantes** chiffrées automatiquement au premier démarrage, puis la base est compactée pour effacer les anciennes pages en clair.

Le test automatique vérifie ces points : rôles refusés, rien de lisible dans la base, le disque ou l'archive, fichier échangé détecté, déchiffrement de la sauvegarde.

### Double authentification

- **Codes TOTP** (RFC 6238), compatibles avec Google Authenticator, Microsoft Authenticator et Aegis. Code vérifié contre les valeurs de test officielles.
- **Connexion en deux étapes :** aucune session n'est ouverte avant le code. L'étape du code expire après 5 minutes et tombe après 5 codes erronés. Les échecs comptent dans le blocage par adresse et par identifiant, et fail2ban les voit.
- **Un code ne sert qu'une fois,** même dans sa fenêtre de 30 secondes.
- **Obligatoire pour les administrateurs** (réglage par défaut `DOUBLE_AUTH=admin`), facultative pour les éditeurs et les lecteurs. Pour un administrateur, tant qu'elle n'est pas activée, la session ne donne accès qu'à sa mise en place, ni fiche, ni document, ni sauvegarde. Les sessions ouvertes avant son activation sont fermées.
- **Secret chiffré** avec la clé de l'application. 10 codes de secours à usage unique, stockés sous forme d'empreinte qu'on ne peut pas inverser sans la clé.
- **Désactivation par l'utilisateur :** il faut le mot de passe et un code. L'administrateur peut retirer celle d'un collègue (téléphone perdu), ce qui ferme ses sessions. Tout est journalisé.

## 3. Ce qui a été durci dans le déploiement

- **systemd :** compte sans privilèges, système en lecture seule sauf le dossier des données, aucune capacité root, appels système restreints, fichiers créés lisibles par le seul service (`UMask=0077`).
- **Caddy** (serveur web du VPS KangaPlace) : bloc prêt dans `deploiement/Caddyfile-fiches`. HTTPS automatique, taille des envois limitée, version masquée, fichiers cachés jamais servis. Testé : l'adresse réelle du visiteur arrive bien à l'application, et le blocage après 10 essais fonctionne derrière Caddy. Caddy n'a pas de limitation par minute intégrée : celle de l'application et fail2ban s'en chargent.
- **nginx** (seulement si le serveur l'utilise à la place de Caddy) :
  - 5 essais de connexion par minute et par adresse, 20 requêtes par seconde ailleurs ;
  - version masquée ;
  - fichiers cachés (`.env`, `.git`) jamais servis ;
  - délais courts contre les connexions lentes.
- **fail2ban :** bannit 1 heure une adresse qui échoue 8 fois en 10 minutes, sur l'application et sur SSH.
- **Sauvegarde locale :** `jeton.txt` lisible par votre seul compte, et refus de toute adresse qui ne commence pas par `https://`.

## 4. Audit du VPS

Copiez `deploiement/audit-vps.sh` sur le VPS et lancez :

```sh
sudo bash audit-vps.sh | tee audit-$(date +%F).txt
```

Le script ne modifie rien. Il vérifie :
- les mises à jour ;
- le pare-feu et les ports ouverts ;
- SSH ;
- fail2ban ;
- les comptes ;
- le service et ses droits ;
- les permissions de `.env` et des données ;
- nginx et les certificats HTTPS ;
- les tentatives d'intrusion des dernières 24 heures.

Le rapport ne contient ni mot de passe ni jeton. Vous pouvez me le coller ici pour que je l'analyse.

## 5. Durcir le VPS

À faire dans cet ordre, **en gardant une session SSH ouverte** pendant toute l'opération, pour ne pas vous enfermer dehors.

### Pare-feu (ufw)

```sh
sudo apt install ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw limit 22/tcp        # SSH, avec limitation des essais (mettez votre port s'il n'est pas 22)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

N'ouvrez jamais le port 3000 : l'application n'est joignable qu'à travers nginx. Fermez aussi, dans le panneau de votre hébergeur, tout ce qui n'est pas 22, 80 et 443.

### SSH par clé uniquement

1. Sur votre ordinateur : `ssh-keygen -t ed25519`, puis `ssh-copy-id utilisateur@ip-du-vps`.
2. Vérifiez que la connexion par clé fonctionne, **dans une nouvelle fenêtre**.
3. Sur le VPS, créez `/etc/ssh/sshd_config.d/90-kangaplace.conf` :
   ```
   PermitRootLogin no
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   MaxAuthTries 3
   X11Forwarding no
   ```
4. `sudo sshd -t && sudo systemctl reload ssh`. Avant de fermer l'ancienne session, testez une nouvelle connexion.

### Mises à jour automatiques et fail2ban

```sh
sudo apt install unattended-upgrades fail2ban
sudo dpkg-reconfigure -plow unattended-upgrades
sudo cp deploiement/fail2ban-kangaplace.conf /etc/fail2ban/filter.d/kangaplace.conf
sudo cp deploiement/fail2ban-kangaplace-jail.conf /etc/fail2ban/jail.d/kangaplace.conf
sudo systemctl restart fail2ban
sudo fail2ban-client status kangaplace
```

## 6. Risques qui restent, à décider par vous

- **La clé de chiffrement est sur le VPS**, dans `.env`. Le chiffrement protège contre le vol d'un disque, d'un instantané chez l'hébergeur ou d'une sauvegarde. Il ne protège pas contre quelqu'un qui prend le contrôle du VPS en root, car il trouverait la clé. D'où l'importance du pare-feu, de SSH par clé et des mises à jour.
- **Perte de la clé = perte des données.** Gardez-en deux copies hors du VPS, jamais à côté des sauvegardes.
- **Le dossier remis en clair** par `dechiffrer-sauvegarde.js` sur votre ordinateur n'est plus protégé : effacez-le après usage, et chiffrez le disque de l'ordinateur (BitLocker ou FileVault).
- **Une seule copie hors du VPS.** Si votre ordinateur est perdu le même mois que le VPS, tout est perdu. Une deuxième copie, sur un disque externe chiffré une fois par semaine, réduit ce risque.
- **Éditeurs et lecteurs sans double authentification (votre choix).** Ils voient les pièces d'identité et les numéros Mobile Money avec leur seul mot de passe. Si l'un d'eux se fait voler le sien, les fiches sont lisibles, et modifiables pour un éditeur. Ils ne peuvent toutefois rien supprimer, ni gérer les comptes, ni télécharger la sauvegarde. Demandez-leur des mots de passe longs et propres à KangaPlace, ou passez à `DOUBLE_AUTH=tous`.
