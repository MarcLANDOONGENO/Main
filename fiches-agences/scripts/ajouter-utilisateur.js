'use strict';
// Crée ou change le mot de passe d'un utilisateur.
// Usage : npm run ajouter-utilisateur -- <identifiant> <admin|editeur|lecteur>
// Le mot de passe est demandé au clavier (il ne s'affiche pas).
const path = require('path');
const readline = require('readline');
const bcrypt = require('bcryptjs');

const { db, ROLES, NOM_RE } = require(path.join(__dirname, '..', 'server.js'));

const nom = String(process.argv[2] || '').trim().toLowerCase();
const role = String(process.argv[3] || '').trim().toLowerCase();
if (!NOM_RE.test(nom) || !ROLES.includes(role)) {
  console.error('Usage : npm run ajouter-utilisateur -- <identifiant> <admin|editeur|lecteur>');
  console.error('  admin   : tout, y compris supprimer des fiches, gérer les comptes et télécharger la sauvegarde');
  console.error('  editeur : créer et modifier les fiches, joindre des pièces');
  console.error('  lecteur : consulter seulement');
  process.exit(1);
}

function demander(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    rl.question(question, (r) => { rl.close(); process.stdout.write('\n'); resolve(r); });
  });
}

(async () => {
  const mdp = await demander('Mot de passe (12 caractères au moins) : ');
  if (mdp.length < 12) { console.error('Mot de passe trop court.'); process.exit(1); }
  const conf = await demander('Confirmez le mot de passe : ');
  if (conf !== mdp) { console.error('Les deux mots de passe ne correspondent pas.'); process.exit(1); }
  db.prepare(`INSERT INTO utilisateurs (nom, hash, cree, role) VALUES (?, ?, ?, ?)
              ON CONFLICT(nom) DO UPDATE SET hash = excluded.hash, role = excluded.role`).run(nom, bcrypt.hashSync(mdp, 12), Date.now(), role);
  db.prepare('DELETE FROM sessions WHERE utilisateur = ?').run(nom);
  console.log(`Utilisateur « ${nom} » enregistré avec le rôle ${role}.`);
})();
