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
const totp = require('../totp');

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
  const secrets = {};
  const cookieDe = (r) => ({ cookie: r.headers.get('set-cookie').split(';')[0] });
  // Connexion complète : mot de passe, puis code de l'application si la 2FA est active,
  // puis mise en place de la 2FA si elle est exigée et absente.
  async function connexion(nom, mdp) {
    let r = await appel('POST', '/api/connexion', {}, { utilisateur: nom, motDePasse: mdp });
    assert.strictEqual(r.status, 200, 'connexion ' + nom);
    let j = await r.json();
    if (j.etape === 'code') {
      // Chaque code ne sert qu'une fois : pour enchaîner les connexions du test, on oublie le dernier code utilisé.
      db.prepare('UPDATE utilisateurs SET totp_compteur = -1 WHERE nom = ?').run(nom.toLowerCase());
      r = await appel('POST', '/api/connexion/code', {}, { attente: j.attente, code: totp.codePour(secrets[nom.toLowerCase()], totp.compteurActuel()) });
      assert.strictEqual(r.status, 200, 'code de connexion ' + nom);
      return cookieDe(r);
    }
    const h = cookieDe(r);
    r = await appel('GET', '/api/moi', h);
    if ((await r.json()).doitActiver) await activer2fa(nom.toLowerCase(), h);
    return h;
  }
  async function activer2fa(nom, h) {
    let r = await appel('POST', '/api/2fa/preparer', h, {});
    assert.strictEqual(r.status, 200, 'préparation 2FA ' + nom);
    const p = await r.json();
    assert.ok(p.qr.startsWith('data:image/svg+xml;base64,'), 'QR code fourni');
    secrets[nom] = p.secret.replace(/ /g, '');
    r = await appel('POST', '/api/2fa/activer', h, { code: '000000' === totp.codePour(secrets[nom], totp.compteurActuel()) ? '111111' : '000000' });
    assert.strictEqual(r.status, 400, 'mauvais code d’activation refusé');
    r = await appel('POST', '/api/2fa/activer', h, { code: totp.codePour(secrets[nom], totp.compteurActuel()) });
    assert.strictEqual(r.status, 200, 'activation 2FA ' + nom);
    return (await r.json()).codesSecours;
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

    // --- Double authentification ---
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'marc', motDePasse: 'motdepasse-admin' });
    const restreint = cookieDe(r);
    r = await appel('GET', '/api/agences', restreint);
    assert.strictEqual(r.status, 403, 'sans 2FA, la session ne donne accès à rien');
    assert.strictEqual((await r.json()).code, '2fa_requise');
    r = await appel('GET', '/api/sauvegarde', restreint);
    assert.strictEqual(r.status, 403, 'sans 2FA, pas de sauvegarde');
    const secoursMarc = await activer2fa('marc', restreint);
    assert.strictEqual(secoursMarc.length, 10, '10 codes de secours');
    r = await appel('GET', '/api/agences', restreint);
    assert.strictEqual(r.status, 200, 'accès ouvert une fois la 2FA active');
    assert.ok(!fs.readFileSync(path.join(tmp, 'fiches.sqlite')).includes(secrets.marc) && !fs.readFileSync(path.join(tmp, 'fiches.sqlite-wal')).includes(secrets.marc), 'secret 2FA chiffré dans la base');

    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'marc', motDePasse: 'motdepasse-admin' });
    let etape = await r.json();
    assert.strictEqual(etape.etape, 'code', 'mot de passe seul insuffisant');
    assert.ok(!r.headers.get('set-cookie'), 'aucune session avant le code');
    const dejaUtilise = totp.codePour(secrets.marc, db.prepare("SELECT totp_compteur c FROM utilisateurs WHERE nom = 'marc'").get().c);
    r = await appel('POST', '/api/connexion/code', {}, { attente: etape.attente, code: dejaUtilise });
    assert.strictEqual(r.status, 401, 'un code déjà utilisé est refusé');
    r = await appel('POST', '/api/connexion/code', {}, { attente: 'faux', code: '123456' });
    assert.strictEqual(r.status, 401, 'attente inconnue refusée');
    r = await appel('POST', '/api/connexion/code', {}, { attente: etape.attente, code: secoursMarc[0].toUpperCase() });
    assert.strictEqual(r.status, 200, 'connexion avec un code de secours');
    assert.strictEqual((await r.json()).secoursUtilise, true);
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'marc', motDePasse: 'motdepasse-admin' });
    etape = await r.json();
    r = await appel('POST', '/api/connexion/code', {}, { attente: etape.attente, code: secoursMarc[0] });
    assert.strictEqual(r.status, 401, 'un code de secours ne sert qu’une fois');
    for (let i = 0; i < 4; i++) await appel('POST', '/api/connexion/code', {}, { attente: etape.attente, code: '000000' });
    r = await appel('POST', '/api/connexion/code', {}, { attente: etape.attente, code: totp.codePour(secrets.marc, totp.compteurActuel() + 1) });
    assert.strictEqual(r.status, 429, 'après 5 codes erronés, il faut recommencer');
    app.locals.reinitialiser();

    const admin = await connexion('Marc', 'motdepasse-admin');
    r = await appel('GET', '/api/moi', admin);
    assert.strictEqual((await r.json()).secoursRestants, 9, 'codes de secours restants');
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

    // Réglage par défaut : 2FA obligatoire pour les administrateurs seulement.
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'paul', motDePasse: 'motdepasse-paul' });
    assert.notStrictEqual((await r.json()).etape, 'code', 'éditeur sans 2FA : mot de passe seul');
    const editeur = cookieDe(r);
    r = await appel('GET', '/api/agences', editeur);
    assert.strictEqual(r.status, 200, 'éditeur sans 2FA : accès direct');
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'lea', motDePasse: 'motdepasse-lea' });
    const lecteur = cookieDe(r);
    r = await appel('GET', '/api/moi', lecteur);
    const moiLea = await r.json();
    assert.strictEqual(moiLea.doitActiver, false, 'lecteur : 2FA non exigée');
    assert.strictEqual(moiLea.obligatoire, false);
    await activer2fa('lea', lecteur);
    r = await appel('GET', '/api/agences', lecteur);
    assert.strictEqual(r.status, 200, 'lecteur avec 2FA volontaire : accès');

    // Passer administrateur rend la 2FA obligatoire tout de suite.
    r = await appel('PUT', '/api/utilisateurs/paul', admin, { role: 'admin' });
    assert.strictEqual(r.status, 200);
    r = await appel('GET', '/api/agences', editeur);
    assert.strictEqual(r.status, 403, 'nouvel administrateur sans 2FA : session limitée');
    r = await appel('PUT', '/api/utilisateurs/paul', admin, { role: 'editeur' });
    r = await appel('GET', '/api/agences', editeur);
    assert.strictEqual(r.status, 200, 'redevenu éditeur : accès rétabli');
    r = await appel('GET', '/api/moi', editeur);
    assert.strictEqual((await r.json()).role, 'editeur');
    r = await appel('GET', '/api/utilisateurs', editeur);
    assert.strictEqual(r.status, 403, 'un éditeur ne gère pas les comptes');
    r = await appel('POST', '/api/utilisateurs/lea/2fa-reinitialiser', editeur, {});
    assert.strictEqual(r.status, 403, 'un éditeur ne retire pas la 2FA d’un autre');
    r = await appel('GET', '/api/utilisateurs', admin);
    assert.deepStrictEqual(Object.fromEntries((await r.json()).map((u) => [u.nom, u.deuxFacteurs])), { lea: 1, marc: 1, paul: 0 }, 'état 2FA de chaque compte');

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

    // --- Sauvegarde de nuit sur le VPS ---
    const nuit = path.join(tmp, 'sauvegardes');
    fs.mkdirSync(nuit, { recursive: true });
    const vieux = Date.now() / 1000 - 40 * 86400;
    for (const j of ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04', '2020-01-05']) {
      const f = path.join(nuit, `kangaplace-fiches-${j}.zip`);
      fs.writeFileSync(f, 'ancienne');
      fs.utimesSync(f, vieux + Number(j.slice(-1)), vieux + Number(j.slice(-1)));
    }
    fs.writeFileSync(path.join(nuit, 'a-garder.txt'), 'autre fichier');
    const sortieNuit = execFileSync('node', [path.join(__dirname, 'sauvegarde-nuit.js')], { env: process.env, encoding: 'utf8' });
    assert.ok(sortieNuit.includes('Sauvegarde de nuit'), 'sauvegarde de nuit faite pendant que le serveur tourne : ' + sortieNuit.trim());
    const restants = fs.readdirSync(nuit).sort();
    const duJour = restants.find((n) => !n.includes('2020') && n.endsWith('.zip'));
    assert.ok(duJour, 'archive du jour créée');
    assert.deepStrictEqual(restants.filter((n) => n.includes('2020')), ['kangaplace-fiches-2020-01-04.zip', 'kangaplace-fiches-2020-01-05.zip'],
      'anciennes effacées, en gardant toujours les 3 plus récentes');
    assert.ok(restants.includes('a-garder.txt'), 'les autres fichiers ne sont pas touchés');
    assert.ok((fs.statSync(path.join(nuit, duJour)).mode & 0o077) === 0, 'archive de nuit lisible par le seul service');
    const extNuit = path.join(tmp, 'extrait-nuit'), clairNuit = path.join(tmp, 'clair-nuit');
    execFileSync('unzip', ['-q', path.join(nuit, duJour), '-d', extNuit]);
    assert.ok(!fs.existsSync(path.join(extNuit, 'sauvegardes')), 'l’archive ne contient pas les autres sauvegardes');
    let fuite = '';
    try { fuite = execFileSync('grep', ['-rl', '-e', 'P00000000', '-e', 'A1234567Z', extNuit], { encoding: 'utf8' }).trim(); } catch { /* aucune correspondance */ }
    assert.strictEqual(fuite, '', 'aucune donnée en clair dans l’archive de nuit');
    const txtNuit = execFileSync('node', [path.join(__dirname, '..', 'sauvegarde', 'dechiffrer-sauvegarde.js'), extNuit, clairNuit], { input: CLE + '\n', encoding: 'utf8' });
    assert.ok(txtNuit.includes('2 fiche(s)'), 'archive de nuit lisible avec la clé');
    r = await appel('GET', '/api/sauvegardes-nuit', admin);
    const etat = await r.json();
    assert.strictEqual(etat[0].nom, duJour, 'état des sauvegardes de nuit pour l’administrateur');
    assert.ok(!('chemin' in etat[0]), 'le chemin sur le disque n’est pas divulgué');
    r = await appel('GET', '/api/sauvegardes-nuit', editeur);
    assert.strictEqual(r.status, 403, 'état des sauvegardes réservé aux administrateurs');

    // --- Retrait de la 2FA ---
    r = await appel('POST', '/api/2fa/desactiver', lecteur, { motDePasse: 'mauvais', code: totp.codePour(secrets.lea, totp.compteurActuel()) });
    assert.strictEqual(r.status, 400, 'désactivation refusée sans le bon mot de passe');
    db.prepare("UPDATE utilisateurs SET totp_compteur = -1 WHERE nom = 'lea'").run();
    r = await appel('POST', '/api/2fa/desactiver', lecteur, { motDePasse: 'motdepasse-lea', code: totp.codePour(secrets.lea, totp.compteurActuel()) });
    assert.strictEqual(r.status, 200, 'désactivation de sa propre 2FA');
    assert.strictEqual((await r.json()).doitActiver, false, 'lecteur : pas redemandée');
    r = await appel('GET', '/api/agences', lecteur);
    assert.strictEqual(r.status, 200, 'lecteur sans 2FA : accès conservé');
    await activer2fa('paul', editeur);
    r = await appel('POST', '/api/utilisateurs/paul/2fa-reinitialiser', admin, {});
    assert.strictEqual(r.status, 200, 'l’administrateur retire la 2FA de paul (téléphone perdu)');
    r = await appel('GET', '/api/agences', editeur);
    assert.strictEqual(r.status, 401, 'les sessions de paul sont fermées');
    r = await appel('POST', '/api/connexion', {}, { utilisateur: 'paul', motDePasse: 'motdepasse-paul' });
    assert.notStrictEqual((await r.json()).etape, 'code', 'paul se reconnecte sans code');
    const editeur2 = await connexion('paul', 'motdepasse-paul');

    // --- Suppression ---
    r = await appel('DELETE', `/api/agences/${id}`, admin);
    assert.strictEqual(r.status, 200, 'suppression par un administrateur');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM documents WHERE agence = ?').get(id).n, 0, 'documents supprimés avec la fiche');
    r = await appel('DELETE', '/api/utilisateurs/paul', admin);
    assert.strictEqual(r.status, 200, 'suppression d’un compte');
    r = await appel('GET', '/api/agences', editeur2);
    assert.strictEqual(r.status, 401, 'la session d’un compte supprimé ne marche plus');

    console.log('Tous les tests sont passés.');
  } finally { srv.close(); }
})().catch((e) => { console.error('ÉCHEC :', e.stack); process.exit(1); });
