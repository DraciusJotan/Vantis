'use strict';

const fs = require('node:fs');
const { Pool, types } = require('pg');

types.setTypeParser(20, (value) => Number(value));
types.setTypeParser(1700, (value) => Number(value));

// SSL para o pooler do Supabase. Por padrão a conexão é criptografada, mas sem verificar a
// cadeia do certificado (o pooler usa um certificado que o Node não valida pela cadeia do sistema).
// Para verificação completa, baixe o certificado do Supabase e aponte PGSSL_CA_FILE para ele.
function sslConfig() {
  if (process.env.PGSSL_CA_FILE) {
    return { ca: fs.readFileSync(process.env.PGSSL_CA_FILE, 'utf8'), rejectUnauthorized: true };
  }
  return { rejectUnauthorized: false };
}

// Lê a conexão em campos separados, sem round-trip pela URL — assim a senha pode conter
// caracteres especiais sem precisar ser URL-encoded. DB_PASSWORD, se definido, tem prioridade.
function connectionConfig() {
  const u = new URL(process.env.DATABASE_URL);
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 5432,
    user: dec(u.username),
    password: process.env.DB_PASSWORD || dec(u.password),
    database: dec(u.pathname.replace(/^\//, '')) || 'postgres',
    ssl: sslConfig(),
  };
}

const pool = new Pool({
  ...connectionConfig(),
  max: 3,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000,
  allowExitOnIdle: true,
});

pool.on('error', (error) => console.error('[db] conexão PostgreSQL ociosa falhou:', error.message));

function postgresPlaceholders(sql) {
  let index = 0;
  let result = '';
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    if (quote) {
      result += char;
      if (char === quote) {
        if (sql[i + 1] === quote) result += sql[++i];
        else quote = null;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      result += char;
    } else if (char === '?') {
      result += `$${++index}`;
    } else {
      result += char;
    }
  }
  return result;
}

function prepare(sql) {
  const table = sql.match(/\bINSERT\s+INTO\s+([a-z_]+)/i);
  const query = postgresPlaceholders(sql).replace(/MAX\(best,\s*excluded\.best\)/gi, (match) => {
    if (!table) throw new Error('Não foi possível converter a atualização de melhor resultado.');
    return `GREATEST(${table[1]}.best, excluded.best)`;
  });
  return {
    async get(...values) {
      const result = await pool.query(query, values);
      return result.rows[0];
    },
    async all(...values) {
      const result = await pool.query(query, values);
      return result.rows;
    },
    async run(...values) {
      const result = await pool.query(query, values);
      return { changes: result.rowCount };
    },
  };
}

const db = {
  prepare,
  exec() {
    throw new Error('db.exec não está disponível no PostgreSQL; aplique os arquivos de supabase/migrations.');
  },
};

const HISTORY_DAYS = 30;
let nextRateLimitCleanup = 0;

async function purgeOldLoginEvents() {
  await prepare('DELETE FROM login_events WHERE at < ?').run(Date.now() - HISTORY_DAYS * 86400000);
}

async function audit(actor, action, target) {
  await prepare('INSERT INTO audit (at, actor, action, target) VALUES (?, ?, ?, ?)')
    .run(Date.now(), actor || null, action, target || null);
}

async function hitRateLimit(bucketKey, now, windowMs) {
  if (now >= nextRateLimitCleanup) {
    nextRateLimitCleanup = now + 6 * 60 * 60 * 1000;
    await prepare('DELETE FROM rate_limits WHERE expires_at <= ?').run(now);
  }
  const expiresAt = now + windowMs;
  const row = await prepare(`INSERT INTO rate_limits (bucket_key, count, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(bucket_key) DO UPDATE SET
      count = CASE WHEN rate_limits.expires_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
      expires_at = CASE WHEN rate_limits.expires_at <= ? THEN excluded.expires_at ELSE rate_limits.expires_at END
    RETURNING count`).get(bucketKey, expiresAt, now, now);
  return row.count;
}

module.exports = {
  db, audit, purgeOldLoginEvents, HISTORY_DAYS,
  isPostgres: true,
  ready: async () => { await pool.query('SELECT 1'); },
  close: () => pool.end(),
  hitRateLimit,
};
