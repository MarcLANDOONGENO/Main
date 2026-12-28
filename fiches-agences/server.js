'use strict';
// Fiches agences partenaires KangaPlace : serveur web, base SQLite et stockage des documents.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const Database = require('better-sqlite3');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { ZipArchive } = require('archiver');
const ch = require('./chiffrement');
const totp = require('./totp');
const QRCode = require('qrcode');

chargerEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'documents');
const NUIT_DIR = path.join(DATA_DIR, 'sauvegardes');
const NUIT_JOURS = Math.max(1, Number(process.env.SAUVEGARDE_JOURS || 30));
const BACKUP_TOKEN = process.env.BACKUP_TOKEN || '';
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false';
const SESSION_DAYS = 7;
// Le préfixe __Host- interdit au navigateur d'accepter ce cookie hors HTTPS ou depuis un sous-domaine.
const COOKIE = COOKIE_SECURE ? '__Host-kp_session' : 'kp_session';
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB || 10);
const TYPES_AUTORISES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const PIECE_RE = /^[a-z]{2,20}$/;
const ROLES = ['admin', 'editeur', 'lecteur'];
const NOM_RE = /^[a-z0-9._-]{3,40}$/;
// Double authentification : « admin » (obligatoire pour les administrateurs, facultative pour les autres : par défaut),
// « tous » (obligatoire pour tous) ou « facultatif ».
const DOUBLE_AUTH = ['tous', 'admin', 'facultatif'].includes(process.env.DOUBLE_AUTH) ? process.env.DOUBLE_AUTH : 'admin';

// Clé de chiffrement des fiches et des documents (obligatoire). Sans elle, les données sont illisibles.
let CLE;
try { CLE = ch.lireCle(process.env.CHIFFREMENT_CLE); } catch (e) {
  console.error('CHIFFREMENT_CLE manquante ou invalide dans .env. Générez-la avec : openssl rand -hex 32');
  console.error('Gardez-en une copie hors du VPS : sans elle, les fiches et les documents sont perdus.');
  process.exit(1);
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const db = ouvrirBase(path.join(DATA_DIR, 'fiches.sqlite'));
migrerChiffrement();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(lireSession);
app.use(verifierOrigine);
app.use(limiterSessionSans2fa);
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

// ---- Connexion ----
// Limite les essais : 10 par adresse IP et 10 par identifiant, sur 15 minutes.
const tentatives = new Map();
app.locals.reinitialiser = () => tentatives.clear();
const FENETRE = 15 * 60 * 1000;
const HASH_FACTICE = bcrypt.hashSync('mot-de-passe-factice', 12);
function compteur(cle) {
  let t = tentatives.get(cle);
  if (!t || Date.now() - t.depuis > FENETRE) { t = { n: 0, depuis: Date.now() }; tentatives.set(cle, t); }
  return t;
}
setInterval(() => {
  for (const [k, t] of tentatives) if (Date.now() - t.depuis > FENETRE) tentatives.delete(k);
}, 60 * 1000).unref();

app.post('/api/connexion', async (req, res) => {
  const { utilisateur, motDePasse } = req.body || {};
  if (typeof utilisateur !== 'string' || typeof motDePasse !== 'string' || utilisateur.length > 60 || motDePasse.length > 200) {
    return res.status(400).json({ erreur: 'Identifiant ou mot de passe incorrect.' });
  }
  const nom = utilisateur.trim().toLowerCase();
  const parIp = compteur('ip:' + req.ip), parNom = compteur('nom:' + nom);
  if (parIp.n >= 10 || parNom.n >= 10) {
    console.warn(`connexion bloquée ip=${req.ip} nom=${nom}`);
    return res.status(429).json({ erreur: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  }
  const u = db.prepare('SELECT * FROM utilisateurs WHERE nom = ?').get(nom);
  const ok = await bcrypt.compare(motDePasse, u ? u.hash : HASH_FACTICE);
  if (!u || !ok) {
    parIp.n += 1; parNom.n += 1;
    console.warn(`connexion refusée ip=${req.ip} nom=${nom}`);
    return res.status(401).json({ erreur: 'Identifiant ou mot de passe incorrect.' });
  }
  if (u.totp_actif) {
    // Mot de passe correct : il reste à donner le code du téléphone (5 minutes, 5 essais).
    const attente = crypto.randomBytes(32).toString('hex');
    enAttente.set(hacher(attente), { nom: u.nom, expire: Date.now() + 5 * 60 * 1000, essais: 0 });
    return res.json({ etape: 'code', attente });
  }
  tentatives.delete('ip:' + req.ip); tentatives.delete('nom:' + nom);
  ouvrirSession(res, u);
  res.json({ utilisateur: u.nom, role: u.role });
});

// Deuxième étape de la connexion : code à 6 chiffres de l'application, ou code de secours.
const enAttente = new Map();
setInterval(() => {
  for (const [k, a] of enAttente) if (a.expire < Date.now()) enAttente.delete(k);
}, 60 * 1000).unref();

app.post('/api/connexion/code', (req, res) => {
  const { attente, code } = req.body || {};
  const cle = typeof attente === 'string' ? hacher(attente) : '';
  const a = enAttente.get(cle);
  if (!a || a.expire < Date.now()) {
    enAttente.delete(cle);
    return res.status(401).json({ erreur: 'Délai dépassé : reconnectez-vous.', recommencer: true });
  }
  const parIp = compteur('ip:' + req.ip), parNom = compteur('nom:' + a.nom);
  if (parIp.n >= 10 || parNom.n >= 10 || a.essais >= 5) {
    enAttente.delete(cle);
    console.warn(`connexion bloquée ip=${req.ip} nom=${a.nom} (code)`);
    return res.status(429).json({ erreur: 'Trop de codes erronés. Réessayez dans 15 minutes.', recommencer: true });
  }
  const u = db.prepare('SELECT * FROM utilisateurs WHERE nom = ?').get(a.nom);
  const methode = u && u.totp_actif ? verifierCode(u, code) : null;
  if (!methode) {
    a.essais += 1; parIp.n += 1; parNom.n += 1;
    console.warn(`connexion refusée ip=${req.ip} nom=${a.nom} (code)`);
    return res.status(401).json({ erreur: 'Code incorrect.' });
  }
  enAttente.delete(cle);
  tentatives.delete('ip:' + req.ip); tentatives.delete('nom:' + a.nom);
  if (methode === 'secours') journal(u.nom, 'connexion avec un code de secours', '');
  ouvrirSession(res, u);
  res.json({ utilisateur: u.nom, role: u.role, secoursUtilise: methode === 'secours' });
});

app.post('/api/deconnexion', (req, res) => {
  if (req.jeton) db.prepare('DELETE FROM sessions WHERE jeton = ?').run(hacher(req.jeton));
  res.clearCookie(COOKIE, { path: '/', secure: COOKIE_SECURE });
  res.json({ ok: true });
});

app.get('/api/moi', exigerSession, (req, res) => {
  const u = db.prepare('SELECT totp_actif, totp_secours FROM utilisateurs WHERE nom = ?').get(req.utilisateur);
  res.json({
    utilisateur: req.utilisateur, role: req.role, deuxFacteurs: Boolean(u.totp_actif), doitActiver: Boolean(req.doitActiver),
    secoursRestants: u.totp_actif ? JSON.parse(u.totp_secours || '[]').length : 0, obligatoire: deuxFacteursObligatoire(req.role),
  });
});

// ---- Double authentification du compte connecté ----
app.post('/api/2fa/preparer', exigerSession, async (req, res) => {
  const u = db.prepare('SELECT totp_actif FROM utilisateurs WHERE nom = ?').get(req.utilisateur);
  if (u.totp_actif) return res.status(400).json({ erreur: 'La double authentification est déjà active.' });
  const secret = totp.nouveauSecret();
  db.prepare('UPDATE utilisateurs SET totp_attente = ? WHERE nom = ?').run(ch.chiffrerTexte(CLE, secret, 'totp-attente:' + req.utilisateur), req.utilisateur);
  const lien = totp.uri(secret, req.utilisateur);
  const svg = await QRCode.toString(lien, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
  res.json({ secret: secret.match(/.{1,4}/g).join(' '), qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') });
});

app.post('/api/2fa/activer', exigerSession, (req, res) => {
  const u = db.prepare('SELECT totp_actif, totp_attente FROM utilisateurs WHERE nom = ?').get(req.utilisateur);
  if (u.totp_actif) return res.status(400).json({ erreur: 'La double authentification est déjà active.' });
  if (!u.totp_attente) return res.status(400).json({ erreur: 'Recommencez la mise en place.' });
  const secret = ch.dechiffrerTexte(CLE, u.totp_attente, 'totp-attente:' + req.utilisateur);
  const k = totp.verifier(secret, String((req.body || {}).code || '').trim());
  if (k === null) return res.status(400).json({ erreur: 'Code incorrect. Vérifiez que l’heure du téléphone est à l’heure automatique.' });
  const secours = totp.codesSecours();
  db.prepare(`UPDATE utilisateurs SET totp_secret = ?, totp_actif = 1, totp_compteur = ?, totp_attente = NULL, totp_secours = ? WHERE nom = ?`)
    .run(ch.chiffrerTexte(CLE, secret, 'totp:' + req.utilisateur), k, JSON.stringify(secours.map((c) => hacherSecours(req.utilisateur, c))), req.utilisateur);
  // Les autres sessions ouvertes avant la double authentification sont fermées.
  db.prepare('DELETE FROM sessions WHERE utilisateur = ? AND jeton != ?').run(req.utilisateur, hacher(req.jeton));
  journal(req.utilisateur, 'active la double authentification', '');
  res.json({ codesSecours: secours });
});

app.post('/api/2fa/secours', exigerSession, (req, res) => {
  const u = db.prepare('SELECT * FROM utilisateurs WHERE nom = ?').get(req.utilisateur);
  if (!u.totp_actif) return res.status(400).json({ erreur: 'La double authentification n’est pas active.' });
  if (verifierCode(u, (req.body || {}).code) !== 'totp') return res.status(400).json({ erreur: 'Code de l’application incorrect.' });
  const secours = totp.codesSecours();
  db.prepare('UPDATE utilisateurs SET totp_secours = ? WHERE nom = ?').run(JSON.stringify(secours.map((c) => hacherSecours(u.nom, c))), u.nom);
  journal(u.nom, 'renouvelle ses codes de secours', '');
  res.json({ codesSecours: secours });
});

app.post('/api/2fa/desactiver', exigerSession, async (req, res) => {
  const { motDePasse, code } = req.body || {};
  const u = db.prepare('SELECT * FROM utilisateurs WHERE nom = ?').get(req.utilisateur);
  if (!u.totp_actif) return res.status(400).json({ erreur: 'La double authentification n’est pas active.' });
  const mdpOk = typeof motDePasse === 'string' && motDePasse.length <= 200 && await bcrypt.compare(motDePasse, u.hash);
  if (!mdpOk || !verifierCode(u, code)) return res.status(400).json({ erreur: 'Mot de passe ou code incorrect.' });
  desactiver2fa(u.nom);
  journal(u.nom, 'désactive la double authentification', '');
  res.json({ ok: true, doitActiver: deuxFacteursObligatoire(u.role) });
});

// ---- Utilisateurs (administrateur seulement) ----
app.get('/api/utilisateurs', exigerRole('admin'), (req, res) => {
  res.json(db.prepare('SELECT nom, role, cree, totp_actif AS deuxFacteurs FROM utilisateurs ORDER BY nom').all());
});

app.put('/api/utilisateurs/:nom', exigerRole('admin'), (req, res) => {
  const nom = String(req.params.nom).toLowerCase();
  const { role, motDePasse } = req.body || {};
  if (!NOM_RE.test(nom)) return res.status(400).json({ erreur: 'Identifiant : 3 à 40 caractères (lettres, chiffres, . _ -).' });
  if (!ROLES.includes(role)) return res.status(400).json({ erreur: 'Rôle inconnu.' });
  const existe = db.prepare('SELECT role FROM utilisateurs WHERE nom = ?').get(nom);
  if (motDePasse !== undefined && (typeof motDePasse !== 'string' || motDePasse.length < 12 || motDePasse.length > 200)) {
    return res.status(400).json({ erreur: 'Le mot de passe doit faire au moins 12 caractères.' });
  }
  if (!existe && !motDePasse) return res.status(400).json({ erreur: 'Donnez un mot de passe au nouvel utilisateur.' });
  if (existe && existe.role === 'admin' && role !== 'admin' && nbAdmins() <= 1) {
    return res.status(400).json({ erreur: 'Il doit rester au moins un administrateur.' });
  }
  db.transaction(() => {
    if (existe) db.prepare('UPDATE utilisateurs SET role = ? WHERE nom = ?').run(role, nom);
    else db.prepare('INSERT INTO utilisateurs (nom, hash, cree, role) VALUES (?, ?, ?, ?)').run(nom, bcrypt.hashSync(motDePasse, 12), Date.now(), role);
    if (existe && motDePasse) {
      db.prepare('UPDATE utilisateurs SET hash = ? WHERE nom = ?').run(bcrypt.hashSync(motDePasse, 12), nom);
      db.prepare('DELETE FROM sessions WHERE utilisateur = ?').run(nom);
    }
  })();
  journal(req.utilisateur, existe ? `modifie utilisateur ${nom} (${role})` : `cree utilisateur ${nom} (${role})`, '');
  res.json({ nom, role });
});

// Téléphone perdu : l'administrateur retire la double authentification d'un collègue, qui devra la remettre.
app.post('/api/utilisateurs/:nom/2fa-reinitialiser', exigerRole('admin'), (req, res) => {
  const nom = String(req.params.nom).toLowerCase();
  if (nom === req.utilisateur) return res.status(400).json({ erreur: 'Pour votre propre compte, utilisez « Ma sécurité ».' });
  if (!db.prepare('SELECT 1 FROM utilisateurs WHERE nom = ?').get(nom)) return res.status(404).json({ erreur: 'Utilisateur introuvable.' });
  desactiver2fa(nom);
  db.prepare('DELETE FROM sessions WHERE utilisateur = ?').run(nom);
  journal(req.utilisateur, `réinitialise la double authentification de ${nom}`, '');
  res.json({ ok: true });
});

app.delete('/api/utilisateurs/:nom', exigerRole('admin'), (req, res) => {
  const nom = String(req.params.nom).toLowerCase();
  if (nom === req.utilisateur) return res.status(400).json({ erreur: 'Vous ne pouvez pas supprimer votre propre compte.' });
  const u = db.prepare('SELECT role FROM utilisateurs WHERE nom = ?').get(nom);
  if (!u) return res.status(404).json({ erreur: 'Utilisateur introuvable.' });
  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE utilisateur = ?').run(nom);
    db.prepare('DELETE FROM utilisateurs WHERE nom = ?').run(nom);
  })();
  journal(req.utilisateur, `supprime utilisateur ${nom}`, '');
  res.json({ ok: true });
});

// ---- Fiches ----
app.get('/api/agences', exigerSession, (req, res) => {
  res.json(lireFiches());
});

app.put('/api/agences/:id', exigerRole('admin', 'editeur'), (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  const fiche = req.body;
  if (!fiche || typeof fiche !== 'object' || Array.isArray(fiche)) return res.status(400).json({ erreur: 'Fiche invalide.' });
  if (JSON.stringify(fiche).length > 500000) return res.status(413).json({ erreur: 'Fiche trop volumineuse.' });
  fiche.id = id;
  fiche.updated = Date.now();
  fiche.modifiePar = req.utilisateur;
  db.prepare(`INSERT INTO agences (id, data, maj) VALUES (?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET data = excluded.data, maj = excluded.maj`)
    .run(id, ch.chiffrerTexte(CLE, JSON.stringify(fiche), 'fiche:' + id), fiche.updated);
  journal(req.utilisateur, 'enregistre', id);
  res.json(fiche);
});

app.delete('/api/agences/:id', exigerRole('admin'), (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  const docs = db.prepare('SELECT fichier FROM documents WHERE agence = ?').all(id);
  db.transaction(() => {
    db.prepare('DELETE FROM documents WHERE agence = ?').run(id);
    db.prepare('DELETE FROM agences WHERE id = ?').run(id);
  })();
  for (const d of docs) fs.rm(path.join(UPLOAD_DIR, d.fichier), { force: true }, () => {});
  fs.rm(path.join(UPLOAD_DIR, id), { recursive: true, force: true }, () => {});
  journal(req.utilisateur, 'supprime', id);
  res.json({ ok: true });
});

// ---- Documents ----
// Le fichier reste en mémoire : il n'est écrit sur le disque qu'une fois chiffré.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, Boolean(TYPES_AUTORISES[file.mimetype])),
});

app.get('/api/agences/:id/documents', exigerSession, (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  res.json(db.prepare('SELECT id, piece, nom, type, taille, ajoute, ajoutePar FROM documents WHERE agence = ? ORDER BY ajoute').all(req.params.id));
});

app.post('/api/agences/:id/documents', exigerRole('admin', 'editeur'), (req, res, next) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  if (!db.prepare('SELECT 1 FROM agences WHERE id = ?').get(req.params.id)) return res.status(404).json({ erreur: 'Enregistrez la fiche avant de joindre des pièces.' });
  upload.single('fichier')(req, res, (err) => {
    if (err) return res.status(400).json({ erreur: err.code === 'LIMIT_FILE_SIZE' ? `Fichier trop lourd (${MAX_FILE_MB} Mo au plus).` : 'Envoi refusé.' });
    if (!req.file) return res.status(400).json({ erreur: 'Formats acceptés : PDF, JPEG, PNG, WebP.' });
    const piece = String(req.body.piece || '');
    if (!PIECE_RE.test(piece)) return res.status(400).json({ erreur: 'Pièce inconnue.' });
    if (!verifierSignature(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ erreur: 'Le contenu du fichier ne correspond pas à son format.' });
    }
    const docId = crypto.randomUUID();
    const fichier = path.join(req.params.id, docId + '.kpe');
    try {
      fs.mkdirSync(path.join(UPLOAD_DIR, req.params.id), { recursive: true });
      ecrireAtomique(path.join(UPLOAD_DIR, fichier), ch.chiffrer(CLE, req.file.buffer, 'doc:' + docId));
    } catch (e) { console.error(e); return res.status(500).json({ erreur: 'Enregistrement du fichier impossible.' }); }
    const doc = {
      id: docId, agence: req.params.id, piece,
      nom: path.basename(req.file.originalname).slice(0, 200),
      fichier, type: req.file.mimetype, taille: req.file.size, ajoute: Date.now(), ajoutePar: req.utilisateur,
    };
    db.prepare('INSERT INTO documents (id, agence, piece, nom, fichier, type, taille, ajoute, ajoutePar) VALUES (@id, @agence, @piece, @nom, @fichier, @type, @taille, @ajoute, @ajoutePar)').run(doc);
    journal(req.utilisateur, 'ajoute document', req.params.id);
    const { fichier: _f, agence: _a, ...visible } = doc;
    res.json(visible);
  });
});

app.get('/api/documents/:docId', exigerSession, (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.docId);
  if (!d) return res.status(404).json({ erreur: 'Document introuvable.' });
  res.set('Content-Type', d.type);
  // Le document est affiché isolé : aucun script qu'il contiendrait ne peut s'exécuter avec la session.
  res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'");
  res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.nom).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`);
  let contenu;
  try { contenu = ch.dechiffrer(CLE, fs.readFileSync(path.join(UPLOAD_DIR, d.fichier)), 'doc:' + d.id); } catch (e) {
    console.error(`document illisible ${d.id} : ${e.message}`);
    return res.status(500).json({ erreur: 'Document illisible (fichier abîmé ou mauvaise clé).' });
  }
  res.send(contenu);
});

app.delete('/api/documents/:docId', exigerRole('admin', 'editeur'), (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.docId);
  if (!d) return res.status(404).json({ erreur: 'Document introuvable.' });
  if (req.role !== 'admin' && d.ajoutePar !== req.utilisateur) {
    return res.status(403).json({ erreur: 'Seul un administrateur peut retirer une pièce ajoutée par quelqu’un d’autre.' });
  }
  db.prepare('DELETE FROM documents WHERE id = ?').run(d.id);
  fs.rm(path.join(UPLOAD_DIR, d.fichier), { force: true }, () => {});
  journal(req.utilisateur, 'supprime document', d.agence);
  res.json({ ok: true });
});

// ---- Sauvegarde : une archive ZIP de la base et de tous les documents ----
// Tout reste chiffré dans l'archive. index.kpe décrit les fiches et les documents,
// pour que sauvegarde/dechiffrer-sauvegarde.js puisse tout remettre en clair avec la clé.
async function ecrireArchive(flux) {
  const tmp = path.join(DATA_DIR, `copie-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.sqlite`);
  try {
    await db.backup(tmp);
    const zip = new ZipArchive({ zlib: { level: 6 } });
    const fini = new Promise((resolve, reject) => {
      zip.on('error', reject);
      flux.on('error', reject);
      flux.on('close', resolve);
    });
    zip.pipe(flux);
    zip.file(tmp, { name: 'fiches.sqlite' });
    const index = {
      cree: Date.now(),
      fiches: lireFiches(),
      documents: db.prepare('SELECT id, agence, piece, nom, fichier, type, taille, ajoute, ajoutePar FROM documents').all(),
    };
    zip.append(ch.chiffrer(CLE, Buffer.from(JSON.stringify(index)), 'index'), { name: 'index.kpe' });
    zip.append(LISEZMOI_SAUVEGARDE, { name: 'LISEZ-MOI.txt' });
    zip.directory(UPLOAD_DIR, 'documents');
    await zip.finalize();
    await fini;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

let sauvegardeEnCours = false;
app.get('/api/sauvegarde', async (req, res) => {
  const auth = req.get('authorization') || '';
  const parJeton = BACKUP_TOKEN.length >= 32 && auth.startsWith('Bearer ') && egal(auth.slice(7), BACKUP_TOKEN);
  if (!parJeton && !req.utilisateur) {
    if (auth) console.warn(`sauvegarde refusée ip=${req.ip}`);
    return res.status(401).json({ erreur: 'Non autorisé.' });
  }
  if (!parJeton && req.role !== 'admin') return res.status(403).json({ erreur: 'Réservé aux administrateurs.' });
  if (sauvegardeEnCours) return res.status(429).json({ erreur: 'Une sauvegarde est déjà en cours.' });
  sauvegardeEnCours = true;
  try {
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="kangaplace-fiches-${dateLocale()}.zip"`);
    await ecrireArchive(res);
    journal(req.utilisateur || 'sauvegarde-auto', 'sauvegarde', '');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ erreur: 'Sauvegarde impossible.' });
    else res.destroy();
  } finally {
    sauvegardeEnCours = false;
  }
});

// État des sauvegardes de nuit faites sur le VPS (administrateurs).
app.get('/api/sauvegardes-nuit', exigerRole('admin'), (req, res) => {
  res.json(listerSauvegardesNuit().map(({ nom, taille, quand }) => ({ nom, taille, quand })));
});

function listerSauvegardesNuit() {
  if (!fs.existsSync(NUIT_DIR)) return [];
  return fs.readdirSync(NUIT_DIR)
    .filter((n) => /^kangaplace-fiches-\d{4}-\d{2}-\d{2}\.zip$/.test(n))
    .map((n) => { const st = fs.statSync(path.join(NUIT_DIR, n)); return { nom: n, taille: st.size, quand: st.mtimeMs, chemin: path.join(NUIT_DIR, n) }; })
    .sort((a, b) => b.quand - a.quand);
}

app.use('/api', (req, res) => res.status(404).json({ erreur: 'Introuvable.' }));
// Ne renvoie jamais le détail technique d'une erreur au navigateur.
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ erreur: 'Requête invalide.' });
  console.error(err);
  res.status(500).json({ erreur: 'Erreur du serveur.' });
});

if (require.main === module) {
  if (BACKUP_TOKEN.length < 32) console.warn('BACKUP_TOKEN absent ou trop court : la sauvegarde automatique est désactivée.');
  if (!COOKIE_SECURE) console.warn('COOKIE_SECURE=false : à utiliser seulement en essai local.');
  app.listen(PORT, '127.0.0.1', () => console.log(`Fiches agences KangaPlace : http://127.0.0.1:${PORT}`));
}
module.exports = { app, db, ROLES, NOM_RE, desactiver2fa, ecrireArchive, listerSauvegardesNuit, journal, NUIT_DIR, NUIT_JOURS, DATA_DIR };

// ---- Outils ----
function ouvrirBase(fichier) {
  fs.mkdirSync(path.dirname(fichier), { recursive: true });
  const base = new Database(fichier);
  base.pragma('journal_mode = WAL');
  base.exec(`
    CREATE TABLE IF NOT EXISTS utilisateurs (nom TEXT PRIMARY KEY, hash TEXT NOT NULL, cree INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (jeton TEXT PRIMARY KEY, utilisateur TEXT NOT NULL, expire INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agences (id TEXT PRIMARY KEY, data TEXT NOT NULL, maj INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, agence TEXT NOT NULL, piece TEXT NOT NULL, nom TEXT NOT NULL,
      fichier TEXT NOT NULL, type TEXT NOT NULL, taille INTEGER NOT NULL, ajoute INTEGER NOT NULL, ajoutePar TEXT);
    CREATE INDEX IF NOT EXISTS documents_agence ON documents(agence);
    CREATE TABLE IF NOT EXISTS journal (quand INTEGER NOT NULL, qui TEXT, quoi TEXT, agence TEXT);
  `);
  // Ajout des rôles : les comptes créés avant cette version deviennent administrateurs.
  if (!base.prepare('PRAGMA table_info(utilisateurs)').all().some((c) => c.name === 'role')) {
    base.exec("ALTER TABLE utilisateurs ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'");
  }
  // Double authentification. Le secret est chiffré ; les codes de secours sont stockés hachés.
  const colonnes = base.prepare('PRAGMA table_info(utilisateurs)').all().map((c) => c.name);
  for (const [c, def] of [['totp_secret', 'TEXT'], ['totp_actif', 'INTEGER NOT NULL DEFAULT 0'], ['totp_compteur', 'INTEGER NOT NULL DEFAULT -1'],
    ['totp_secours', 'TEXT'], ['totp_attente', 'TEXT']]) {
    if (!colonnes.includes(c)) base.exec(`ALTER TABLE utilisateurs ADD COLUMN ${c} ${def}`);
  }
  base.prepare('DELETE FROM sessions WHERE expire < ?').run(Date.now());
  return base;
}

function lireSession(req, res, next) {
  const cookie = (req.get('cookie') || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(COOKIE + '='));
  if (cookie) {
    const jeton = cookie.slice(COOKIE.length + 1);
    const s = db.prepare(`SELECT s.utilisateur, s.expire, u.role, u.totp_actif FROM sessions s
                          JOIN utilisateurs u ON u.nom = s.utilisateur WHERE s.jeton = ?`).get(hacher(jeton));
    if (s && s.expire > Date.now()) {
      req.utilisateur = s.utilisateur; req.role = s.role; req.jeton = jeton;
      req.doitActiver = !s.totp_actif && deuxFacteursObligatoire(s.role);
    }
  }
  next();
}

function deuxFacteursObligatoire(role) { return DOUBLE_AUTH === 'tous' || (DOUBLE_AUTH === 'admin' && role === 'admin'); }

// Tant que la double authentification obligatoire n'est pas activée, la session ne sert qu'à l'activer.
function limiterSessionSans2fa(req, res, next) {
  if (!req.doitActiver || !req.path.startsWith('/api/')) return next();
  if (['/api/moi', '/api/deconnexion', '/api/2fa/preparer', '/api/2fa/activer'].includes(req.path)) return next();
  return res.status(403).json({ erreur: 'Activez d’abord la double authentification.', code: '2fa_requise' });
}

function ouvrirSession(res, u) {
  db.prepare('DELETE FROM sessions WHERE expire < ?').run(Date.now());
  const jeton = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (jeton, utilisateur, expire) VALUES (?, ?, ?)').run(hacher(jeton), u.nom, Date.now() + SESSION_DAYS * 86400000);
  res.cookie(COOKIE, jeton, {
    httpOnly: true, secure: COOKIE_SECURE, sameSite: 'strict', maxAge: SESSION_DAYS * 86400000, path: '/',
  });
}

function hacherSecours(nom, code) {
  return crypto.createHmac('sha256', CLE).update('secours:' + nom + ':' + totp.normaliserSecours(code)).digest('hex');
}

// Vérifie un code de l'application ('totp') ou un code de secours ('secours', qui ne servira plus). Sinon null.
function verifierCode(u, code) {
  const c = String(code || '').trim();
  if (/^\d{6}$/.test(c)) {
    const secret = ch.dechiffrerTexte(CLE, u.totp_secret, 'totp:' + u.nom);
    const k = totp.verifier(secret, c, u.totp_compteur);
    if (k === null) return null;
    db.prepare('UPDATE utilisateurs SET totp_compteur = ? WHERE nom = ?').run(k, u.nom);
    return 'totp';
  }
  if (totp.normaliserSecours(c).length !== 8) return null;
  const h = hacherSecours(u.nom, c);
  const liste = JSON.parse(u.totp_secours || '[]');
  const i = liste.findIndex((x) => egal(x, h));
  if (i < 0) return null;
  liste.splice(i, 1);
  db.prepare('UPDATE utilisateurs SET totp_secours = ? WHERE nom = ?').run(JSON.stringify(liste), u.nom);
  return 'secours';
}

function desactiver2fa(nom) {
  db.prepare('UPDATE utilisateurs SET totp_secret = NULL, totp_actif = 0, totp_compteur = -1, totp_secours = NULL, totp_attente = NULL WHERE nom = ?').run(nom);
}

function exigerSession(req, res, next) {
  if (!req.utilisateur) return res.status(401).json({ erreur: 'Connexion requise.' });
  next();
}

function exigerRole(...roles) {
  return (req, res, next) => {
    if (!req.utilisateur) return res.status(401).json({ erreur: 'Connexion requise.' });
    if (!roles.includes(req.role)) return res.status(403).json({ erreur: 'Votre rôle ne permet pas cette action.' });
    next();
  };
}

function nbAdmins() { return db.prepare("SELECT COUNT(*) n FROM utilisateurs WHERE role = 'admin'").get().n; }

function lireFiches() {
  return db.prepare('SELECT id, data FROM agences ORDER BY maj DESC').all().map((r) => JSON.parse(ch.dechiffrerTexte(CLE, r.data, 'fiche:' + r.id)));
}

function ecrireAtomique(fichier, contenu) {
  const tmp = fichier + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, contenu, { mode: 0o600 });
  fs.renameSync(tmp, fichier);
}

// Chiffre les fiches et les documents enregistrés avant l'activation du chiffrement. Sans effet ensuite.
function migrerChiffrement() {
  let f = 0, d = 0;
  for (const r of db.prepare('SELECT id, data FROM agences').all()) {
    if (ch.estTexteChiffre(r.data)) continue;
    db.prepare('UPDATE agences SET data = ? WHERE id = ?').run(ch.chiffrerTexte(CLE, r.data, 'fiche:' + r.id), r.id);
    f++;
  }
  for (const doc of db.prepare('SELECT id, agence, fichier FROM documents').all()) {
    const ancien = path.join(UPLOAD_DIR, doc.fichier);
    if (!fs.existsSync(ancien)) continue;
    const contenu = fs.readFileSync(ancien);
    if (ch.estChiffre(contenu)) continue;
    const nouveau = path.join(doc.agence, doc.id + '.kpe');
    ecrireAtomique(path.join(UPLOAD_DIR, nouveau), ch.chiffrer(CLE, contenu, 'doc:' + doc.id));
    db.prepare('UPDATE documents SET fichier = ? WHERE id = ?').run(nouveau, doc.id);
    if (nouveau !== doc.fichier) fs.rmSync(ancien, { force: true });
    d++;
  }
  if (f || d) {
    console.log(`Chiffrement des données existantes : ${f} fiche(s), ${d} document(s).`);
    // Efface aussi les anciennes pages de la base qui pouvaient contenir les fiches en clair.
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.exec('VACUUM');
  }
}

// Refuse les écritures venant d'un autre site (protection CSRF en plus du cookie SameSite=Strict).
function verifierOrigine(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origine = req.get('origin');
  let hote = null;
  try { hote = origine ? new URL(origine).host : null; } catch { hote = '?'; }
  if (origine && hote !== req.get('host')) return res.status(403).json({ erreur: 'Origine refusée.' });
  next();
}

function verifierSignature(b, type) {
  if (!b || b.length < 12) return false;
  if (type === 'application/pdf') return b.subarray(0, 4).toString() === '%PDF';
  if (type === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (type === 'image/png') return b.subarray(1, 4).toString() === 'PNG';
  if (type === 'image/webp') return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  return false;
}

const LISEZMOI_SAUVEGARDE = `Sauvegarde des fiches agences KangaPlace.

Tout est chiffré : sans la clé CHIFFREMENT_CLE (fichier .env du VPS), ces fichiers sont illisibles.

- Pour lire les fiches et les documents sur votre ordinateur :
    node dechiffrer-sauvegarde.js <dossier de cette archive décompressée> <dossier de sortie>
  (script fourni dans le dossier « sauvegarde » de l'application)
- Pour restaurer le VPS : remettez fiches.sqlite et le dossier documents dans le dossier des données,
  avec la même clé dans .env.
`;

function journal(qui, quoi, agence) {
  db.prepare('INSERT INTO journal (quand, qui, quoi, agence) VALUES (?, ?, ?, ?)').run(Date.now(), qui, quoi, agence);
}
function hacher(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function egal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function dateLocale() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function chargerEnv(fichier) {
  if (!fs.existsSync(fichier)) return;
  for (const ligne of fs.readFileSync(fichier, 'utf8').split(/\r?\n/)) {
    const m = ligne.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
