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

chargerEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'documents');
const BACKUP_TOKEN = process.env.BACKUP_TOKEN || '';
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false';
const SESSION_DAYS = 7;
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB || 10);
const TYPES_AUTORISES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const PIECE_RE = /^[a-z]{2,20}$/;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const db = ouvrirBase(path.join(DATA_DIR, 'fiches.sqlite'));

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'",
  });
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(lireSession);
app.use(verifierOrigine);
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

// ---- Connexion ----
const tentatives = new Map();
app.post('/api/connexion', (req, res) => {
  const ip = req.ip;
  const t = tentatives.get(ip) || { n: 0, depuis: Date.now() };
  if (Date.now() - t.depuis > 15 * 60 * 1000) { t.n = 0; t.depuis = Date.now(); }
  if (t.n >= 10) return res.status(429).json({ erreur: 'Trop de tentatives. Réessayez dans 15 minutes.' });
  const { utilisateur, motDePasse } = req.body || {};
  const u = typeof utilisateur === 'string'
    ? db.prepare('SELECT * FROM utilisateurs WHERE nom = ?').get(utilisateur.trim().toLowerCase())
    : null;
  if (!u || typeof motDePasse !== 'string' || !bcrypt.compareSync(motDePasse, u.hash)) {
    t.n += 1; tentatives.set(ip, t);
    return res.status(401).json({ erreur: 'Identifiant ou mot de passe incorrect.' });
  }
  tentatives.delete(ip);
  const jeton = crypto.randomBytes(32).toString('hex');
  const expire = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('INSERT INTO sessions (jeton, utilisateur, expire) VALUES (?, ?, ?)').run(hacher(jeton), u.nom, expire);
  res.cookie('kp_session', jeton, {
    httpOnly: true, secure: COOKIE_SECURE, sameSite: 'strict', maxAge: SESSION_DAYS * 86400000, path: '/',
  });
  res.json({ utilisateur: u.nom });
});

app.post('/api/deconnexion', (req, res) => {
  if (req.jeton) db.prepare('DELETE FROM sessions WHERE jeton = ?').run(hacher(req.jeton));
  res.clearCookie('kp_session', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/moi', exigerSession, (req, res) => res.json({ utilisateur: req.utilisateur }));

// ---- Fiches ----
app.get('/api/agences', exigerSession, (req, res) => {
  const rows = db.prepare('SELECT data FROM agences ORDER BY maj DESC').all();
  res.json(rows.map((r) => JSON.parse(r.data)));
});

app.put('/api/agences/:id', exigerSession, (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  const fiche = req.body;
  if (!fiche || typeof fiche !== 'object' || Array.isArray(fiche)) return res.status(400).json({ erreur: 'Fiche invalide.' });
  fiche.id = id;
  fiche.updated = Date.now();
  fiche.modifiePar = req.utilisateur;
  db.prepare(`INSERT INTO agences (id, data, maj) VALUES (?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET data = excluded.data, maj = excluded.maj`)
    .run(id, JSON.stringify(fiche), fiche.updated);
  journal(req.utilisateur, 'enregistre', id);
  res.json(fiche);
});

app.delete('/api/agences/:id', exigerSession, (req, res) => {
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
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(UPLOAD_DIR, req.params.id);
      fs.mkdir(dir, { recursive: true }, (e) => cb(e, dir));
    },
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + TYPES_AUTORISES[file.mimetype]),
  }),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, Boolean(TYPES_AUTORISES[file.mimetype])),
});

app.get('/api/agences/:id/documents', exigerSession, (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  res.json(db.prepare('SELECT id, piece, nom, type, taille, ajoute, ajoutePar FROM documents WHERE agence = ? ORDER BY ajoute').all(req.params.id));
});

app.post('/api/agences/:id/documents', exigerSession, (req, res, next) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ erreur: 'Identifiant invalide.' });
  upload.single('fichier')(req, res, (err) => {
    if (err) return res.status(400).json({ erreur: err.code === 'LIMIT_FILE_SIZE' ? `Fichier trop lourd (${MAX_FILE_MB} Mo au plus).` : 'Envoi refusé.' });
    if (!req.file) return res.status(400).json({ erreur: 'Formats acceptés : PDF, JPEG, PNG, WebP.' });
    const piece = String(req.body.piece || '');
    if (!PIECE_RE.test(piece)) { fs.rm(req.file.path, { force: true }, () => {}); return res.status(400).json({ erreur: 'Pièce inconnue.' }); }
    if (!verifierSignature(req.file.path, req.file.mimetype)) {
      fs.rm(req.file.path, { force: true }, () => {});
      return res.status(400).json({ erreur: 'Le contenu du fichier ne correspond pas à son format.' });
    }
    const doc = {
      id: crypto.randomUUID(), agence: req.params.id, piece,
      nom: path.basename(req.file.originalname).slice(0, 200),
      fichier: path.join(req.params.id, req.file.filename),
      type: req.file.mimetype, taille: req.file.size, ajoute: Date.now(), ajoutePar: req.utilisateur,
    };
    db.prepare('INSERT INTO documents (id, agence, piece, nom, fichier, type, taille, ajoute, ajoutePar) VALUES (@id, @agence, @piece, @nom, @fichier, @type, @taille, @ajoute, @ajoutePar)').run(doc);
    journal(req.utilisateur, 'ajoute document', req.params.id);
    const { fichier, agence, ...visible } = doc;
    res.json(visible);
  });
});

app.get('/api/documents/:docId', exigerSession, (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.docId);
  if (!d) return res.status(404).json({ erreur: 'Document introuvable.' });
  res.set('Content-Type', d.type);
  res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.nom)}`);
  res.sendFile(path.join(UPLOAD_DIR, d.fichier));
});

app.delete('/api/documents/:docId', exigerSession, (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.docId);
  if (!d) return res.status(404).json({ erreur: 'Document introuvable.' });
  db.prepare('DELETE FROM documents WHERE id = ?').run(d.id);
  fs.rm(path.join(UPLOAD_DIR, d.fichier), { force: true }, () => {});
  journal(req.utilisateur, 'supprime document', d.agence);
  res.json({ ok: true });
});

// ---- Sauvegarde : une archive ZIP de la base et de tous les documents ----
app.get('/api/sauvegarde', async (req, res) => {
  const auth = req.get('authorization') || '';
  const parJeton = BACKUP_TOKEN && auth.startsWith('Bearer ') && egal(auth.slice(7), BACKUP_TOKEN);
  if (!parJeton && !req.utilisateur) return res.status(401).json({ erreur: 'Non autorisé.' });
  const tmp = path.join(DATA_DIR, `copie-${Date.now()}.sqlite`);
  try {
    await db.backup(tmp);
    const jour = dateLocale();
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="kangaplace-fiches-${jour}.zip"`);
    const zip = new ZipArchive({ zlib: { level: 6 } });
    zip.on('error', (e) => { console.error(e); res.destroy(e); });
    res.on('close', () => fs.rm(tmp, { force: true }, () => {}));
    zip.pipe(res);
    zip.file(tmp, { name: 'fiches.sqlite' });
    const fiches = db.prepare('SELECT data FROM agences ORDER BY maj DESC').all().map((r) => JSON.parse(r.data));
    zip.append(JSON.stringify(fiches, null, 2), { name: 'fiches.json' });
    zip.directory(UPLOAD_DIR, 'documents');
    await zip.finalize();
    journal(req.utilisateur || 'sauvegarde-auto', 'sauvegarde', '');
  } catch (e) {
    fs.rm(tmp, { force: true }, () => {});
    console.error(e);
    if (!res.headersSent) res.status(500).json({ erreur: 'Sauvegarde impossible.' });
  }
});

app.use('/api', (req, res) => res.status(404).json({ erreur: 'Introuvable.' }));

if (require.main === module) {
  app.listen(PORT, '127.0.0.1', () => console.log(`Fiches agences KangaPlace : http://127.0.0.1:${PORT}`));
}
module.exports = { app, db };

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
  base.prepare('DELETE FROM sessions WHERE expire < ?').run(Date.now());
  return base;
}

function lireSession(req, res, next) {
  const cookie = (req.get('cookie') || '').split(';').map((c) => c.trim()).find((c) => c.startsWith('kp_session='));
  if (cookie) {
    const jeton = cookie.slice('kp_session='.length);
    const s = db.prepare('SELECT utilisateur, expire FROM sessions WHERE jeton = ?').get(hacher(jeton));
    if (s && s.expire > Date.now()) { req.utilisateur = s.utilisateur; req.jeton = jeton; }
  }
  next();
}

function exigerSession(req, res, next) {
  if (!req.utilisateur) return res.status(401).json({ erreur: 'Connexion requise.' });
  next();
}

// Refuse les écritures venant d'un autre site (protection CSRF en plus du cookie SameSite=Strict).
function verifierOrigine(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origine = req.get('origin');
  if (origine && new URL(origine).host !== req.get('host')) return res.status(403).json({ erreur: 'Origine refusée.' });
  next();
}

function verifierSignature(fichier, type) {
  const fd = fs.openSync(fichier, 'r');
  const b = Buffer.alloc(12);
  fs.readSync(fd, b, 0, 12, 0);
  fs.closeSync(fd);
  if (type === 'application/pdf') return b.subarray(0, 4).toString() === '%PDF';
  if (type === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (type === 'image/png') return b.subarray(1, 4).toString() === 'PNG';
  if (type === 'image/webp') return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  return false;
}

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
