'use strict';
const crypto = require('node:crypto');
const { db, isPostgres, hitRateLimit } = require('./db');

// ---------- Senhas (scrypt + salt aleatório, comparação em tempo constante) ----------
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 128 * 1024 * 1024 };

function scryptAsync(password, salt, params) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: SCRYPT.maxmem },
      (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scryptAsync(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'),
    { N: Number(N), r: Number(r), p: Number(p), keylen: expected.length });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

// Hash "falso" usado quando o usuário não existe, para que o tempo de resposta
// não revele quais nomes de usuário estão cadastrados.
let dummyHashPromise = null;
function dummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(crypto.randomBytes(16).toString('hex'));
  return dummyHashPromise;
}

// Impressão digital do IP (HMAC): usada só para barrar novos cadastros de uma origem banida.
// Guardamos o hash, nunca o IP em si. Chave: segredo do ambiente (em produção, a DATABASE_URL já é secreta).
const IP_SECRET = process.env.VANTIS_SECRET || process.env.DATABASE_URL || 'vantis-segredo-local';
function ipFingerprint(ip) {
  return crypto.createHmac('sha256', IP_SECRET).update(String(ip || '')).digest('hex');
}

// ---------- Validação ----------
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;

function validateUsername(u) {
  return typeof u === 'string' && USERNAME_RE.test(u);
}

function validatePassword(p) {
  if (typeof p !== 'string') return 'Senha inválida.';
  if (p.length < 4) return 'A senha precisa ter pelo menos 4 caracteres.';
  if (p.length > 128) return 'A senha pode ter no máximo 128 caracteres.';
  if (!/\p{Lu}/u.test(p) || !/\p{Ll}/u.test(p)) return 'A senha precisa ter letras maiúsculas e minúsculas.';
  return null;
}

// ---------- Sessões ----------
const IDLE_MS = 2 * 60 * 60 * 1000;      // 2h sem uso encerra a sessão
const ABSOLUTE_MS = 12 * 60 * 60 * 1000; // 12h no máximo, mesmo em uso

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Cria a sessão. `meta` = { device, device_type, ip_masked, loc: {label, kind, lat, lon} } (sem IP completo).
 * Com `recordLogin`, também grava a entrada no histórico de 30 dias.
 */
async function createSession(userId, meta = {}, recordLogin = false) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const loc = meta.loc || {};
  const row = [meta.device || '', meta.device_type || '', meta.ip_masked || '', loc.label || '', loc.kind || 'unknown', loc.lat ?? null, loc.lon ?? null];
  await db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at, device, device_type, ip_masked, loc_label, loc_kind, lat, lon)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(sha256(token), userId, now, now, now + ABSOLUTE_MS, ...row);
  if (recordLogin) {
    await db.prepare(`INSERT INTO login_events (user_id, at, device, device_type, ip_masked, loc_label, loc_kind, lat, lon)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(userId, now, ...row);
  }
  return token;
}

/** Id público de uma sessão: prefixo do hash do token (o token em si nunca sai do cookie). */
const publicSessionId = (tokenHash) => tokenHash.slice(0, 16);

async function getSession(token) {
  if (!token || token.length > 100) return null;
  const th = sha256(token);
  const row = await db.prepare(`
    SELECT s.token_hash, s.last_seen, s.expires_at, s.device,
           u.id, u.username, u.nickname, u.role, u.status
      FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`).get(th);
  if (!row) return null;
  const now = Date.now();
  if (now > row.expires_at || now - row.last_seen > IDLE_MS) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
    return null;
  }
  if (row.status === 'revoked') {
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    return null;
  }
  if (now - row.last_seen > 60 * 1000) {
    await db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, th);
  }
  return {
    tokenHash: th,
    needsMeta: !row.device, // sessão criada antes do registro de dispositivo/local
    user: { id: row.id, username: row.username, nickname: row.nickname, role: row.role, status: row.status },
  };
}

/** Completa dispositivo, IP mascarado e local de uma sessão antiga (não cria entrada no histórico). */
async function fillSessionMeta(tokenHash, meta) {
  const loc = meta.loc || {};
  await db.prepare(`UPDATE sessions SET device = ?, device_type = ?, ip_masked = ?, loc_label = ?, loc_kind = ?, lat = ?, lon = ?
               WHERE token_hash = ? AND device = ''`)
    .run(meta.device || '', meta.device_type || '', meta.ip_masked || '', loc.label || '', loc.kind || 'unknown', loc.lat ?? null, loc.lon ?? null, tokenHash);
}

async function destroySession(token) {
  if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

async function destroyUserSessions(userId) {
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

async function purgeExpiredSessions() {
  const now = Date.now();
  await db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen < ?').run(now, now - IDLE_MS);
}

// ---------- Limitador de tentativas ----------
class RateLimiter {
  constructor(limit, windowMs, name, memoryOnly = false) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.name = name;
    this.memoryOnly = memoryOnly; // true = nunca toca o banco (evita 1 ida à rede por requisição)
    this.hits = new Map();
  }
  async hit(key) {
    const now = Date.now();
    if (isPostgres && !this.memoryOnly) {
      const bucketKey = crypto.createHmac('sha256', process.env.DATABASE_URL)
        .update(`${this.name}:${key}`).digest('hex');
      return (await hitRateLimit(bucketKey, now, this.windowMs)) <= this.limit;
    }
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    arr.push(now);
    this.hits.set(key, arr);
    return arr.length <= this.limit;
  }
  sweep() {
    const now = Date.now();
    for (const [k, arr] of this.hits) {
      const fresh = arr.filter((t) => now - t < this.windowMs);
      if (fresh.length) this.hits.set(k, fresh); else this.hits.delete(k);
    }
  }
  clear() { this.hits.clear(); } // zera os contadores em memória (o banco é limpo à parte)
}

module.exports = {
  hashPassword, verifyPassword, dummyHash, ipFingerprint,
  validateUsername, validatePassword,
  createSession, getSession, fillSessionMeta, destroySession, destroyUserSessions, purgeExpiredSessions, publicSessionId,
  IDLE_MS, ABSOLUTE_MS,
  RateLimiter,
};
