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

chargerEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'documents');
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
  tentatives.delete('ip:' + req.ip); tentatives.delete('nom:' + nom);
  db.prepare('DELETE FROM sessions WHERE expire < ?').run(Date.now());
  const jeton = crypto.randomBytes(32).toString('hex');
  const expire = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('INSERT INTO sessions (jeton, utilisateur, expire) VALUES (?, ?, ?)').run(hacher(jeton), u.nom, expire);
  res.cookie(COOKIE, jeton, {
    httpOnly: true, secure: COOKIE_SECURE, sameSite: 'strict', maxAge: SESSION_DAYS * 86400000, path: '/',
  });
  res.json({ utilisateur: u.nom, role: u.role });
});

app.post('/api/deconnexion', (req, res) => {
  if (req.jeton) db.prepare('DELETE FROM sessions WHERE jeton = ?').run(hacher(req.jeton));
  res.clearCookie(COOKIE, { path: '/', secure: COOKIE_SECURE });
  res.json({ ok: true });
});

app.get('/api/moi', exigerSession, (req, res) => res.json({ utilisateur: req.utilisateur, role: req.role }));

// ---- Utilisateurs (administrateur seulement) ----
app.get('/api/utilisateurs', exigerRole('admin'), (req, res) => {
  res.json(db.prepare('SELECT nom, role, cree FROM utilisateurs ORDER BY nom').all());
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
  res.on('close', () => { sauvegardeEnCours = false; });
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
    // Tout reste chiffré dans l'archive. index.kpe décrit les fiches et les documents,
    // pour que sauvegarde/dechiffrer-sauvegarde.js puisse tout remettre en clair avec la clé.
    const index = {
      cree: Date.now(),
      fiches: lireFiches(),
      documents: db.prepare('SELECT id, agence, piece, nom, fichier, type, taille, ajoute, ajoutePar FROM documents').all(),
    };
    zip.append(ch.chiffrer(CLE, Buffer.from(JSON.stringify(index)), 'index'), { name: 'index.kpe' });
    zip.append(LISEZMOI_SAUVEGARDE, { name: 'LISEZ-MOI.txt' });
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
module.exports = { app, db, ROLES, NOM_RE };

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
  base.prepare('DELETE FROM sessions WHERE expire < ?').run(Date.now());
  return base;
}

function lireSession(req, res, next) {
  const cookie = (req.get('cookie') || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(COOKIE + '='));
  if (cookie) {
    const jeton = cookie.slice(COOKIE.length + 1);
    const s = db.prepare(`SELECT s.utilisateur, s.expire, u.role FROM sessions s
                          JOIN utilisateurs u ON u.nom = s.utilisateur WHERE s.jeton = ?`).get(hacher(jeton));
    if (s && s.expire > Date.now()) { req.utilisateur = s.utilisateur; req.role = s.role; req.jeton = jeton; }
  }
  next();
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
