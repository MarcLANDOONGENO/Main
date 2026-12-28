'use strict';
// Remet en clair une sauvegarde des fiches agences KangaPlace, sur votre ordinateur.
// Ne demande que Node.js (aucune installation de module).
//
// 1. Décompressez kangaplace-fiches-AAAA-MM-JJ.zip (clic droit > Extraire tout).
// 2. node dechiffrer-sauvegarde.js "<dossier décompressé>" "<dossier de sortie>"
//    La clé (CHIFFREMENT_CLE) est demandée au clavier, ou lue dans le fichier cle.txt placé à côté de ce script.
//
// Résultat : fiches.json (toutes les fiches) et un dossier par agence avec ses pièces.
// Ce dossier de sortie est EN CLAIR : effacez-le quand vous avez fini.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

function dechiffrer(cle, blob, contexte) {
  if (blob.length < 32 || blob.subarray(0, 4).toString() !== 'KPE1') throw new Error('fichier non chiffré ou abîmé');
  const d = crypto.createDecipheriv('aes-256-gcm', cle, blob.subarray(4, 16));
  d.setAAD(Buffer.from(contexte));
  d.setAuthTag(blob.subarray(16, 32));
  return Buffer.concat([d.update(blob.subarray(32)), d.final()]);
}

// Nom de fichier sûr : pas de séparateur de dossier ni de caractère interdit sous Windows.
function nomSur(s, defaut) {
  const n = String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120);
  return n || defaut;
}

function demanderCle() {
  const fichier = path.join(__dirname, 'cle.txt');
  if (fs.existsSync(fichier)) return Promise.resolve(fs.readFileSync(fichier, 'utf8').trim());
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const q = 'Clé de chiffrement (64 caractères) : ';
    rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
    rl.question(q, (r) => { rl.close(); process.stdout.write('\n'); resolve(r.trim()); });
  });
}

(async () => {
  const [entree, sortie] = process.argv.slice(2);
  if (!entree || !sortie) {
    console.error('Usage : node dechiffrer-sauvegarde.js "<dossier décompressé>" "<dossier de sortie>"');
    process.exit(1);
  }
  const indexFichier = path.join(entree, 'index.kpe');
  if (!fs.existsSync(indexFichier)) { console.error('index.kpe introuvable : décompressez d’abord l’archive.'); process.exit(1); }
  const hex = await demanderCle();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) { console.error('Clé invalide.'); process.exit(1); }
  const cle = Buffer.from(hex, 'hex');

  let index;
  try { index = JSON.parse(dechiffrer(cle, fs.readFileSync(indexFichier), 'index').toString('utf8')); } catch {
    console.error('Impossible de déchiffrer : mauvaise clé ou archive abîmée.'); process.exit(1);
  }
  fs.mkdirSync(sortie, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(sortie, 'fiches.json'), JSON.stringify(index.fiches, null, 2), { mode: 0o600 });

  const noms = new Map(index.fiches.map((f) => [f.id, nomSur(f.nom || f.denomination, f.id)]));
  const utilises = new Set();
  let ok = 0, ko = 0;
  for (const d of index.documents) {
    const source = path.resolve(entree, 'documents', d.fichier);
    if (!source.startsWith(path.resolve(entree, 'documents') + path.sep)) { ko++; continue; }
    try {
      const contenu = dechiffrer(cle, fs.readFileSync(source), 'doc:' + d.id);
      const dossier = path.join(sortie, noms.get(d.agence) || nomSur(d.agence, 'agence'));
      fs.mkdirSync(dossier, { recursive: true, mode: 0o700 });
      let nom = `${nomSur(d.piece, 'piece')} - ${nomSur(d.nom, d.id)}`;
      while (utilises.has(path.join(dossier, nom).toLowerCase())) nom = '1-' + nom;
      utilises.add(path.join(dossier, nom).toLowerCase());
      fs.writeFileSync(path.join(dossier, nom), contenu, { mode: 0o600 });
      ok++;
    } catch (e) {
      console.error(`Document ${d.nom} : ${e.message}`); ko++;
    }
  }
  console.log(`${index.fiches.length} fiche(s) et ${ok} document(s) remis en clair dans ${sortie}.` + (ko ? ` ${ko} document(s) illisible(s).` : ''));
  console.log('Pensez à effacer ce dossier quand vous avez fini.');
})();
