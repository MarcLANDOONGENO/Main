'use strict';
// Crée ou change le mot de passe d'un utilisateur.
// Usage : npm run ajouter-utilisateur -- <identifiant>
// Le mot de passe est demandé au clavier (il ne s'affiche pas).
const path = require('path');
const readline = require('readline');
const bcrypt = require('bcryptjs');

const { db } = require(path.join(__dirname, '..', 'server.js'));

const nom = String(process.argv[2] || '').trim().toLowerCase();
if (!/^[a-z0-9._-]{3,40}$/.test(nom)) {
  console.error('Usage : npm run ajouter-utilisateur -- <identifiant>  (3 à 40 caractères : lettres, chiffres, . _ -)');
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
  db.prepare(`INSERT INTO utilisateurs (nom, hash, cree) VALUES (?, ?, ?)
              ON CONFLICT(nom) DO UPDATE SET hash = excluded.hash`).run(nom, bcrypt.hashSync(mdp, 12), Date.now());
  db.prepare('DELETE FROM sessions WHERE utilisateur = ?').run(nom);
  console.log(`Utilisateur « ${nom} » enregistré.`);
})();
