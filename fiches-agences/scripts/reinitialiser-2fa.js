'use strict';
// Retire la double authentification d'un compte (téléphone perdu et plus de codes de secours).
// Le compte devra la remettre en place à sa prochaine connexion.
// Usage : npm run reinitialiser-2fa -- <identifiant>
const path = require('path');
const { db, desactiver2fa } = require(path.join(__dirname, '..', 'server.js'));

const nom = String(process.argv[2] || '').trim().toLowerCase();
const u = db.prepare('SELECT nom FROM utilisateurs WHERE nom = ?').get(nom);
if (!u) { console.error('Usage : npm run reinitialiser-2fa -- <identifiant>  (compte introuvable)'); process.exit(1); }
desactiver2fa(nom);
db.prepare('DELETE FROM sessions WHERE utilisateur = ?').run(nom);
db.prepare('INSERT INTO journal (quand, qui, quoi, agence) VALUES (?, ?, ?, ?)').run(Date.now(), 'console du serveur', `réinitialise la double authentification de ${nom}`, '');
console.log(`Double authentification retirée pour « ${nom} ». Elle lui sera redemandée à la prochaine connexion.`);
