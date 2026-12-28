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

## 2. Ce qui a été durci dans le déploiement

- **systemd :** compte sans privilèges, système en lecture seule sauf le dossier des données, aucune capacité root, appels système restreints, fichiers créés lisibles par le seul service (`UMask=0077`).
- **nginx :**
  - 5 essais de connexion par minute et par adresse, 20 requêtes par seconde ailleurs ;
  - version masquée ;
  - fichiers cachés (`.env`, `.git`) jamais servis ;
  - délais courts contre les connexions lentes.
- **fail2ban :** bannit 1 heure une adresse qui échoue 8 fois en 10 minutes, sur l'application et sur SSH.
- **Sauvegarde locale :** `jeton.txt` lisible par votre seul compte, et refus de toute adresse qui ne commence pas par `https://`.

## 3. Audit du VPS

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

## 4. Durcir le VPS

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

## 5. Risques qui restent, à décider par vous

- **Tous les comptes ont les mêmes droits.** Un collègue peut supprimer une fiche. Chaque action est notée dans le journal de la base, et la sauvegarde du soir permet de restaurer. Je peux ajouter un rôle « lecture seule » ou réserver la suppression à l'administrateur si besoin.
- **Pas de double authentification.** Je recommande des mots de passe longs et différents pour chaque collègue. Un code à usage unique (application d'authentification) peut être ajouté.
- **Les documents ne sont pas chiffrés sur le disque du VPS.** Ils sont protégés par les permissions, mais restent lisibles par root ou par l'hébergeur. Pour plus de sûreté, chiffrez le volume chez l'hébergeur si possible.
- **Les sauvegardes sur votre ordinateur** contiennent tout : chiffrez le disque (BitLocker ou FileVault) et ne les copiez pas sur une clé USB non chiffrée.
- **Une seule copie hors du VPS.** Si votre ordinateur est perdu le même mois que le VPS, tout est perdu. Une deuxième copie, sur un disque externe chiffré une fois par semaine, réduit ce risque.
