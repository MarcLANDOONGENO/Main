'use strict';
// Chiffrement AES-256-GCM des fiches et des documents.
// Format d'un contenu chiffré : "KPE1" (4 octets) | IV (12 octets) | étiquette (16 octets) | données chiffrées.
// L'étiquette garantit qu'un contenu modifié ou déplacé (autre fiche, autre document) est refusé.
const crypto = require('crypto');

const MAGIC = Buffer.from('KPE1');
const PREFIXE_TEXTE = 'kpe1:';

function lireCle(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex.trim())) {
    throw new Error('Clé de chiffrement invalide : il faut 64 caractères hexadécimaux (openssl rand -hex 32).');
  }
  return Buffer.from(hex.trim(), 'hex');
}

function chiffrer(cle, donnees, contexte) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cle, iv);
  c.setAAD(Buffer.from(contexte));
  const ct = Buffer.concat([c.update(donnees), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}

function dechiffrer(cle, blob, contexte) {
  if (!estChiffre(blob)) throw new Error('Contenu non chiffré.');
  const d = crypto.createDecipheriv('aes-256-gcm', cle, blob.subarray(4, 16));
  d.setAAD(Buffer.from(contexte));
  d.setAuthTag(blob.subarray(16, 32));
  return Buffer.concat([d.update(blob.subarray(32)), d.final()]);
}

function estChiffre(blob) {
  return Buffer.isBuffer(blob) && blob.length >= 32 && blob.subarray(0, 4).equals(MAGIC);
}

// Variante texte, pour la colonne de la base.
function chiffrerTexte(cle, texte, contexte) {
  return PREFIXE_TEXTE + chiffrer(cle, Buffer.from(texte, 'utf8'), contexte).toString('base64');
}
function dechiffrerTexte(cle, valeur, contexte) {
  if (!valeur.startsWith(PREFIXE_TEXTE)) throw new Error('Texte non chiffré.');
  return dechiffrer(cle, Buffer.from(valeur.slice(PREFIXE_TEXTE.length), 'base64'), contexte).toString('utf8');
}
function estTexteChiffre(valeur) { return typeof valeur === 'string' && valeur.startsWith(PREFIXE_TEXTE); }

module.exports = { lireCle, chiffrer, dechiffrer, estChiffre, chiffrerTexte, dechiffrerTexte, estTexteChiffre };
