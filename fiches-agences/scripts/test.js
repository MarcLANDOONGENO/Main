'use strict';
// Test de bout en bout sur une base temporaire : npm test
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-fiches-'));
const CLE = crypto.randomBytes(32).toString('hex');
process.env.DATA_DIR = tmp;
process.env.BACKUP_TOKEN = crypto.randomBytes(32).toString('hex');
process.env.CHIFFREMENT_CLE = CLE;
process.env.COOKIE_SECURE = 'false';

// Base « ancienne version » : sans rôles, fiche et document en clair. Le serveur doit tout migrer.
{
  const old = new Database(path.join(tmp, 'fiches.sqlite'));
  old.exec(`CREATE TABLE utilisateurs (nom TEXT PRIMARY KEY, hash TEXT NOT NULL, cree INTEGER NOT NULL);
    CREATE TABLE agences (id TEXT PRIMARY KEY, data TEXT NOT NULL, maj INTEGER NOT NULL);
    CREATE TABLE documents (id TEXT PRIMARY KEY, agence TEXT NOT NULL, piece TEXT NOT NULL, nom TEXT NOT NULL,
      fichier TEXT NOT NULL, type TEXT NOT NULL, taille INTEGER NOT NULL, ajoute INTEGER NOT NULL, ajoutePar TEXT);`);
  old.prepare('INSERT INTO utilisateurs VALUES (?, ?, ?)').run('marc', bcrypt.hashSync('motdepasse-admin', 4), 1);
  old.prepare('INSERT INTO agences VALUES (?, ?, ?)').run('ancienne-0001', JSON.stringify({ id: 'ancienne-0001', nom: 'Ancienne Agence Kwilu' }), 1);
  fs.mkdirSync(path.join(tmp, 'documents', 'ancienne-0001'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'documents', 'ancienne-0001', 'vieux.pdf'), '%PDF-1.4 ancien document en clair');
  old.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('doc-ancien-01', 'ancienne-0001', 'pid', 'vieux.pdf', 'ancienne-0001/vieux.pdf', 'application/pdf', 33, 1, 'marc');
  old.close();
}

const { app, db } = require('../server.js');
const json = { 'Content-Type': 'application/json' };

(async () => {
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const appel = (methode, url, h = {}, body) => fetch(base + url, { method: methode, headers: { ...h, ...(body !== undefined ? json : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  async function connexion(nom, mdp) {
    const r = await appel('POST', '/api/connexion', {}, { utilisateur: nom, motDePasse: mdp });
    assert.strictEqual(r.status, 200, 'connexion ' + nom);
    return { cookie: r.headers.get('set-cookie').split(';')[0] };
  }
  try {
    // --- Migration ---
    assert.strictEqual(db.prepare("SELECT role FROM utilisateurs WHERE nom = 'marc'").get().role, 'admin', 'compte existant devenu administrateur');
    const brut = fs.readFileSync(path.join(tmp, 'fiches.sqlite'));
    assert.ok(!brut.includes('Ancienne Agence Kwilu'), 'ancienne fiche chiffrée dans la base');
    const docAncien = db.prepare("SELECT fichier FROM documents WHERE id = 'doc-ancien-01'").get().fichier;
    assert.ok(!fs.existsSync(path.join(tmp, 'documents', 'ancienne-0001', 'vieux.pdf')), 'ancien fichier en clair effacé');
    assert.ok(!fs.readFileSync(path.join(tmp, 'documents', docAncien)).includes('%PDF'), 'ancien document chiffré');

    let r = await appel('GET', '/api/agences');
    assert.strictEqual(r.status, 401, 'liste sans connexion refusée');
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'marc', motDePasse: 'faux' });
    assert.strictEqual(r.status, 401, 'mauvais mot de passe refusé');

    for (let i = 0; i < 9; i++) await appel('POST', '/api/connexion', {}, { utilisateur: 'cible', motDePasse: 'x' + i });
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'cible', motDePasse: 'y' });
    assert.strictEqual(r.status, 429, 'blocage après 10 essais');
    app.locals.reinitialiser();

    const admin = await connexion('Marc', 'motdepasse-admin');
    r = await appel('GET', '/api/agences', admin);
    assert.strictEqual((await r.json())[0].nom, 'Ancienne Agence Kwilu', 'ancienne fiche relue en clair par l’application');
    r = await appel('GET', '/api/documents/doc-ancien-01', admin);
    assert.ok((await r.text()).startsWith('%PDF'), 'ancien document relu');

    // --- Comptes et rôles ---
    r = await appel('PUT', '/api/utilisateurs/paul', admin, { role: 'editeur', motDePasse: 'motdepasse-paul' });
    assert.strictEqual(r.status, 200, 'création d’un éditeur');
    r = await appel('PUT', '/api/utilisateurs/lea', admin, { role: 'lecteur', motDePasse: 'court' });
    assert.strictEqual(r.status, 400, 'mot de passe trop court refusé');
    r = await appel('PUT', '/api/utilisateurs/lea', admin, { role: 'lecteur', motDePasse: 'motdepasse-lea' });
    assert.strictEqual(r.status, 200, 'création d’un lecteur');
    r = await appel('PUT', '/api/utilisateurs/marc', admin, { role: 'editeur' });
    assert.strictEqual(r.status, 400, 'le dernier administrateur ne peut pas perdre son rôle');
    r = await appel('DELETE', '/api/utilisateurs/marc', admin);
    assert.strictEqual(r.status, 400, 'impossible de supprimer son propre compte');

    const editeur = await connexion('paul', 'motdepasse-paul');
    const lecteur = await connexion('lea', 'motdepasse-lea');
    r = await appel('GET', '/api/moi', editeur);
    assert.strictEqual((await r.json()).role, 'editeur');
    r = await appel('GET', '/api/utilisateurs', editeur);
    assert.strictEqual(r.status, 403, 'un éditeur ne gère pas les comptes');

    const id = 'test-agence-0001';
    r = await appel('PUT', `/api/agences/${id}`, lecteur, { nom: 'X' });
    assert.strictEqual(r.status, 403, 'un lecteur ne peut pas enregistrer');
    r = await appel('PUT', `/api/agences/${id}`, editeur, { nom: 'Trans Kasaï', statut: 'En cours', nif: 'A1234567Z' });
    assert.strictEqual(r.status, 200, 'enregistrement par un éditeur');
    assert.ok(!fs.readFileSync(path.join(tmp, 'fiches.sqlite')).includes('A1234567Z'), 'fiche chiffrée dans la base');
    assert.ok(!fs.readFileSync(path.join(tmp, 'fiches.sqlite-wal')).includes('A1234567Z'), 'fiche chiffrée dans le journal de la base');
    r = await appel('GET', '/api/agences', lecteur);
    assert.strictEqual((await r.json()).length, 2, 'un lecteur consulte les fiches');

    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...editeur, ...json, Origin: 'https://autre-site.example' }, body: '{}' });
    assert.strictEqual(r.status, 403, 'écriture depuis un autre site refusée');
    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...editeur, ...json, Origin: 'null' }, body: '{}' });
    assert.strictEqual(r.status, 403, 'origine « null » refusée sans plantage');
    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...editeur, ...json }, body: '{mauvais json' });
    assert.strictEqual(r.status, 400, 'JSON invalide refusé proprement');

    // --- Documents ---
    const envoi = (qui, agence, contenu, type = 'application/pdf') => {
      const fd = new FormData();
      fd.append('piece', 'pid');
      fd.append('fichier', new Blob([contenu], { type }), 'carte-identite.pdf');
      return fetch(`${base}/api/agences/${agence}/documents`, { method: 'POST', headers: qui, body: fd });
    };
    r = await envoi(editeur, 'inexistante-0001', '%PDF-1.4\n');
    assert.strictEqual(r.status, 404, 'pièce refusée pour une fiche inexistante');
    r = await envoi(lecteur, id, '%PDF-1.4\n');
    assert.strictEqual(r.status, 403, 'un lecteur ne joint pas de pièce');
    r = await envoi(editeur, id, '<script>alert(1)</script>');
    assert.strictEqual(r.status, 400, 'faux PDF refusé');
    r = await envoi(editeur, id, '%PDF-1.4\n% passeport P00000000\n');
    assert.strictEqual(r.status, 200, 'envoi PDF');
    const doc = await r.json();
    const surDisque = db.prepare('SELECT fichier FROM documents WHERE id = ?').get(doc.id).fichier;
    const octets = fs.readFileSync(path.join(tmp, 'documents', surDisque));
    assert.ok(!octets.includes('%PDF') && !octets.includes('P00000000'), 'document chiffré sur le disque');
    assert.ok((fs.statSync(path.join(tmp, 'documents', surDisque)).mode & 0o077) === 0, 'document lisible par le seul service');

    r = await appel('GET', `/api/documents/${doc.id}`);
    assert.strictEqual(r.status, 401, 'document sans connexion refusé');
    r = await appel('GET', `/api/documents/${doc.id}`, lecteur);
    assert.ok(r.headers.get('content-security-policy').startsWith('sandbox'), 'document isolé (CSP sandbox)');
    assert.strictEqual(r.headers.get('cache-control'), 'no-store', 'pas de mise en cache des données');
    assert.ok((await r.text()).includes('P00000000'), 'document déchiffré à la lecture');

    // Un fichier chiffré déplacé sur un autre document est refusé (contexte authentifié).
    fs.copyFileSync(path.join(tmp, 'documents', surDisque), path.join(tmp, 'documents', docAncien));
    r = await appel('GET', '/api/documents/doc-ancien-01', admin);
    assert.strictEqual(r.status, 500, 'fichier échangé détecté');

    r = await appel('DELETE', '/api/documents/doc-ancien-01', editeur);
    assert.strictEqual(r.status, 403, 'un éditeur ne retire pas la pièce d’un autre');
    r = await appel('DELETE', `/api/agences/${id}`, editeur);
    assert.strictEqual(r.status, 403, 'un éditeur ne supprime pas de fiche');

    // --- Sauvegarde ---
    r = await appel('GET', '/api/sauvegarde');
    assert.strictEqual(r.status, 401, 'sauvegarde sans jeton refusée');
    r = await appel('GET', '/api/sauvegarde', { Authorization: 'Bearer mauvais' });
    assert.strictEqual(r.status, 401, 'sauvegarde avec mauvais jeton refusée');
    r = await appel('GET', '/api/sauvegarde', editeur);
    assert.strictEqual(r.status, 403, 'sauvegarde réservée aux administrateurs');
    r = await appel('GET', '/api/sauvegarde', { Authorization: 'Bearer ' + process.env.BACKUP_TOKEN });
    assert.strictEqual(r.status, 200, 'sauvegarde avec jeton');
    const zip = Buffer.from(await r.arrayBuffer());
    assert.strictEqual(zip.subarray(0, 2).toString(), 'PK', 'archive ZIP');
    const zf = path.join(tmp, 'sauvegarde.zip');
    fs.writeFileSync(zf, zip);
    const ext = path.join(tmp, 'extrait'), sortie = path.join(tmp, 'en-clair');
    execFileSync('unzip', ['-q', zf, '-d', ext]);
    let tout = '';
    try { tout = execFileSync('grep', ['-rl', '-e', 'P00000000', '-e', 'A1234567Z', ext], { encoding: 'utf8' }).trim(); } catch { /* grep : aucune correspondance */ }
    assert.strictEqual(tout, '', 'aucune donnée en clair dans l’archive');

    const cleFichier = path.join(__dirname, '..', 'sauvegarde', 'cle.txt');
    assert.ok(!fs.existsSync(cleFichier), 'pas de cle.txt laissé dans le dépôt');
    const sortieTxt = execFileSync('node', [path.join(__dirname, '..', 'sauvegarde', 'dechiffrer-sauvegarde.js'), ext, sortie],
      { input: CLE + '\n', encoding: 'utf8' });
    assert.ok(sortieTxt.includes('2 fiche(s) et 1 document(s)') && sortieTxt.includes('1 document(s) illisible(s)'), 'déchiffrement de la sauvegarde (le document échangé plus haut est refusé) : ' + sortieTxt.trim());
    const fiches = JSON.parse(fs.readFileSync(path.join(sortie, 'fiches.json'), 'utf8'));
    assert.ok(fiches.some((f) => f.nif === 'A1234567Z'), 'fiches remises en clair');
    assert.ok(fs.readFileSync(path.join(sortie, 'Trans Kasaï', 'pid - carte-identite.pdf'), 'utf8').includes('P00000000'), 'document remis en clair');

    // --- Suppression ---
    r = await appel('DELETE', `/api/agences/${id}`, admin);
    assert.strictEqual(r.status, 200, 'suppression par un administrateur');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM documents WHERE agence = ?').get(id).n, 0, 'documents supprimés avec la fiche');
    r = await appel('DELETE', '/api/utilisateurs/paul', admin);
    assert.strictEqual(r.status, 200, 'suppression d’un compte');
    r = await appel('GET', '/api/agences', editeur);
    assert.strictEqual(r.status, 401, 'la session d’un compte supprimé ne marche plus');

    console.log('Tous les tests sont passés.');
  } finally { srv.close(); }
})().catch((e) => { console.error('ÉCHEC :', e.stack); process.exit(1); });
