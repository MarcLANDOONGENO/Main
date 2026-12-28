'use strict';
// Sauvegarde de nuit, faite sur le VPS lui-même (lancée chaque nuit par le minuteur systemd).
// Crée sauvegardes/kangaplace-fiches-AAAA-MM-JJ.zip dans le dossier des données, chiffrée comme
// la sauvegarde téléchargée, puis efface celles de plus de SAUVEGARDE_JOURS jours (30 par défaut).
// À la main : sudo -u kangaplace npm run sauvegarde-nuit
const fs = require('fs');
const path = require('path');
const srv = require(path.join(__dirname, '..', 'server.js'));

const MARGE = 200 * 1024 * 1024; // garde au moins 200 Mo libres sur le disque

function jour(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function taille(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' Mo' : Math.ceil(n / 1024) + ' Ko'; }
function tailleDonnees(dir) {
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (p !== srv.NUIT_DIR) t += tailleDonnees(p); } else t += fs.statSync(p).size;
  }
  return t;
}

(async () => {
  fs.mkdirSync(srv.NUIT_DIR, { recursive: true, mode: 0o700 });
  // Pas de sauvegarde si elle risque de remplir le disque : on garde les anciennes intactes.
  const libre = (() => { const s = fs.statfsSync(srv.NUIT_DIR); return s.bavail * s.bsize; })();
  const besoin = tailleDonnees(srv.DATA_DIR) + MARGE;
  if (libre < besoin) {
    console.error(`ÉCHEC sauvegarde de nuit : espace disque insuffisant (${taille(libre)} libres, ${taille(besoin)} nécessaires).`);
    srv.journal('sauvegarde-nuit', 'échec : disque plein', '');
    process.exit(1);
  }

  const nom = `kangaplace-fiches-${jour()}.zip`;
  const cible = path.join(srv.NUIT_DIR, nom);
  const tmp = cible + '.part';
  try {
    await srv.ecrireArchive(fs.createWriteStream(tmp, { mode: 0o600 }));
    fs.renameSync(tmp, cible);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    console.error('ÉCHEC sauvegarde de nuit :', e.message);
    srv.journal('sauvegarde-nuit', 'échec', '');
    process.exit(1);
  }

  // Efface les sauvegardes trop anciennes, mais garde toujours au moins les 3 plus récentes.
  const limite = Date.now() - srv.NUIT_JOURS * 86400000;
  const toutes = srv.listerSauvegardesNuit();
  let effacees = 0;
  toutes.slice(3).filter((s) => s.quand < limite).forEach((s) => { fs.rmSync(s.chemin, { force: true }); effacees++; });
  for (const n of fs.readdirSync(srv.NUIT_DIR)) if (n.endsWith('.part')) fs.rmSync(path.join(srv.NUIT_DIR, n), { force: true });

  srv.journal('sauvegarde-nuit', 'sauvegarde', '');
  console.log(`Sauvegarde de nuit : ${nom} (${taille(fs.statSync(cible).size)}). ${toutes.length - effacees} sauvegarde(s) conservée(s), ${effacees} effacée(s).`);
  process.exit(0);
})();
