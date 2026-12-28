'use strict';
// Test de bout en bout sur une base temporaire : npm test
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const bcrypt = require('bcryptjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-fiches-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_TOKEN = require('crypto').randomBytes(32).toString('hex');
process.env.COOKIE_SECURE = 'false';
const { app, db } = require('../server.js');

(async () => {
  db.prepare('INSERT INTO utilisateurs (nom, hash, cree) VALUES (?, ?, ?)').run('equipe', bcrypt.hashSync('motdepasse-test', 4), Date.now());
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    let r = await fetch(base + '/api/agences');
    assert.strictEqual(r.status, 401, 'liste sans connexion refusée');

    r = await fetch(base + '/api/connexion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ utilisateur: 'equipe', motDePasse: 'faux' }) });
    assert.strictEqual(r.status, 401, 'mauvais mot de passe refusé');

    for (let i = 0; i < 9; i++) await fetch(base + '/api/connexion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ utilisateur: 'cible', motDePasse: 'x' + i }) });
    r = await fetch(base + '/api/connexion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ utilisateur: 'cible', motDePasse: 'y' }) });
    assert.strictEqual(r.status, 429, 'blocage après 10 essais');
    // l'adresse de test est bloquée aussi : on remet le compteur à zéro pour la suite
    require('../server.js').app.locals.reinitialiser?.();

    r = await fetch(base + '/api/connexion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ utilisateur: 'Equipe', motDePasse: 'motdepasse-test' }) });
    assert.strictEqual(r.status, 200, 'connexion');
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const h = { cookie };

    const id = 'test-agence-0001';
    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ nom: 'Trans Kasaï', statut: 'En cours', bus: [{ immat: 'KN-1234' }] }) });
    assert.strictEqual(r.status, 200, 'enregistrement');

    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...h, 'Content-Type': 'application/json', Origin: 'https://autre-site.example' }, body: '{}' });
    assert.strictEqual(r.status, 403, 'écriture depuis un autre site refusée');

    r = await fetch(base + '/api/agences', { headers: h });
    const liste = await r.json();
    assert.strictEqual(liste.length, 1); assert.strictEqual(liste[0].nom, 'Trans Kasaï'); assert.strictEqual(liste[0].modifiePar, 'equipe');

    const orphelin = new FormData();
    orphelin.append('piece', 'pid');
    orphelin.append('fichier', new Blob([Buffer.from('%PDF-1.4\n')], { type: 'application/pdf' }), 'x.pdf');
    r = await fetch(`${base}/api/agences/inexistante-0001/documents`, { method: 'POST', headers: h, body: orphelin });
    assert.strictEqual(r.status, 404, 'pièce refusée pour une fiche inexistante');

    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...h, 'Content-Type': 'application/json', Origin: 'null' }, body: '{}' });
    assert.strictEqual(r.status, 403, 'origine « null » refusée sans plantage');

    r = await fetch(`${base}/api/agences/${id}`, { method: 'PUT', headers: { ...h, 'Content-Type': 'application/json' }, body: '{mauvais json' });
    assert.strictEqual(r.status, 400, 'JSON invalide refusé proprement');

    const fd = new FormData();
    fd.append('piece', 'pid');
    fd.append('fichier', new Blob([Buffer.from('%PDF-1.4\n% test\n')], { type: 'application/pdf' }), 'carte-identite.pdf');
    r = await fetch(`${base}/api/agences/${id}/documents`, { method: 'POST', headers: h, body: fd });
    assert.strictEqual(r.status, 200, 'envoi PDF');
    const doc = await r.json();

    const faux = new FormData();
    faux.append('piece', 'pid');
    faux.append('fichier', new Blob(['<script>alert(1)</script>'], { type: 'application/pdf' }), 'faux.pdf');
    r = await fetch(`${base}/api/agences/${id}/documents`, { method: 'POST', headers: h, body: faux });
    assert.strictEqual(r.status, 400, 'faux PDF refusé');

    r = await fetch(`${base}/api/documents/${doc.id}`);
    assert.strictEqual(r.status, 401, 'document sans connexion refusé');
    r = await fetch(`${base}/api/documents/${doc.id}`, { headers: h });
    assert.ok(r.headers.get('content-security-policy').startsWith('sandbox'), 'document isolé (CSP sandbox)');
    assert.ok((await r.text()).startsWith('%PDF'), 'lecture du document');
    assert.strictEqual(r.headers.get('cache-control'), 'no-store', 'pas de mise en cache des données');

    r = await fetch(base + '/api/sauvegarde');
    assert.strictEqual(r.status, 401, 'sauvegarde sans jeton refusée');
    r = await fetch(base + '/api/sauvegarde', { headers: { Authorization: 'Bearer mauvais' } });
    assert.strictEqual(r.status, 401, 'sauvegarde avec mauvais jeton refusée');
    r = await fetch(base + '/api/sauvegarde', { headers: { Authorization: 'Bearer ' + process.env.BACKUP_TOKEN } });
    assert.strictEqual(r.status, 200, 'sauvegarde avec jeton');
    const zip = Buffer.from(await r.arrayBuffer());
    assert.strictEqual(zip.subarray(0, 2).toString(), 'PK', 'archive ZIP');
    const zf = path.join(tmp, 'test.zip');
    fs.writeFileSync(zf, zip);
    console.log('Taille de la sauvegarde :', zip.length, 'octets ->', zf);

    r = await fetch(`${base}/api/agences/${id}`, { method: 'DELETE', headers: h });
    assert.strictEqual(r.status, 200, 'suppression');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM documents').get().n, 0, 'documents supprimés avec la fiche');

    console.log('Tous les tests sont passés.');
  } finally { srv.close(); }
})().catch((e) => { console.error('ÉCHEC :', e.stack); process.exit(1); });
