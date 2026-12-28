'use strict';
// Codes à usage unique (TOTP, RFC 6238) compatibles avec Google Authenticator, Microsoft Authenticator, Aegis, etc.
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIODE = 30;

function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(val << (5 - bits)) & 31];
  return out;
}

function depuisBase32(s) {
  const propre = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const c of propre) {
    val = (val << 5) | ALPHABET.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function nouveauSecret() { return base32(crypto.randomBytes(20)); }

function codePour(secret, compteur) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(compteur));
  const h = crypto.createHmac('sha1', depuisBase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

function compteurActuel(maintenant = Date.now()) { return Math.floor(maintenant / 1000 / PERIODE); }

// Renvoie le compteur accepté (pour refuser qu'un même code serve deux fois), ou null.
// Tolère un décalage d'horloge de ±30 secondes.
function verifier(secret, code, dernierCompteur = -1, maintenant = Date.now()) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const c = compteurActuel(maintenant);
  for (const k of [c, c - 1, c + 1]) {
    if (k <= dernierCompteur) continue;
    const attendu = Buffer.from(codePour(secret, k));
    if (crypto.timingSafeEqual(attendu, Buffer.from(String(code)))) return k;
  }
  return null;
}

function uri(secret, compte, emetteur = 'KangaPlace') {
  const e = encodeURIComponent(emetteur);
  return `otpauth://totp/${e}:${encodeURIComponent(compte)}?secret=${secret}&issuer=${e}&algorithm=SHA1&digits=6&period=${PERIODE}`;
}

// Codes de secours : 10 codes de la forme abcd-efgh, sans caractères ambigus (0/o, 1/l).
function codesSecours(n = 10) {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: n }, () => {
    const s = Array.from({ length: 8 }, () => a[crypto.randomInt(a.length)]).join('');
    return s.slice(0, 4) + '-' + s.slice(4);
  });
}
function normaliserSecours(code) { return String(code).toLowerCase().replace(/[^a-z0-9]/g, ''); }

module.exports = { nouveauSecret, codePour, compteurActuel, verifier, uri, codesSecours, normaliserSecours, base32, depuisBase32 };
