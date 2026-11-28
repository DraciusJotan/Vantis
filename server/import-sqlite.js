'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');

const DATA_DIR = process.env.VANTIS_DATA_DIR || path.join(__dirname, '..', 'data');
const sourcePath = path.resolve(process.argv[2] || path.join(DATA_DIR, 'vantis.db'));
const tables = [
  'users',
  'sessions',
  'progress',
  'module_notes',
  'study_goals',
  'quiz_results',
  'quiz_review',
  'sim_results',
  'lab_progress',
  'announcements',
  'audit',
  'login_events',
];
const identityTables = ['users', 'announcements', 'audit', 'login_events'];

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL para o Supabase antes de importar.');
  if (!fs.existsSync(sourcePath)) throw new Error(`Banco SQLite não encontrado: ${sourcePath}`);

  // Mesma conexão do servidor: SSL do pooler sem travar na cadeia, senha crua (sem URL-encode).
  const u = new URL(process.env.DATABASE_URL);
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const ssl = process.env.PGSSL_CA_FILE
    ? { ca: fs.readFileSync(process.env.PGSSL_CA_FILE, 'utf8'), rejectUnauthorized: true }
    : { rejectUnauthorized: false };
  const pool = new Pool({
    host: u.hostname,
    port: u.port ? Number(u.port) : 5432,
    user: dec(u.username),
    password: process.env.DB_PASSWORD || dec(u.password),
    database: dec(u.pathname.replace(/^\//, '')) || 'postgres',
    ssl,
    max: 1,
    connectionTimeoutMillis: 10000,
  });
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  let client;

  try {
    client = await pool.connect();
    const sourceUsers = source.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
    if (!sourceUsers) throw new Error('O banco SQLite não contém a tabela users.');

    await client.query('BEGIN');
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    for (const table of tables) {
      const { rows } = await client.query(`SELECT COUNT(*) AS count FROM public."${table}"`);
      if (Number(rows[0].count) !== 0) {
        throw new Error(`A tabela ${table} no Supabase não está vazia; importação cancelada para evitar mesclar dados.`);
      }
    }

    for (const table of tables) {
      const exists = source.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      if (!exists) continue;
      const columns = source.prepare(`PRAGMA table_info("${table}")`).all().map((column) => column.name);
      const rows = source.prepare(`SELECT * FROM "${table}"`).all();
      if (!rows.length) continue;

      const insertColumns = columns.filter((column) => Object.hasOwn(rows[0], column));
      const quotedColumns = insertColumns.map((column) => `"${column.replace(/"/g, '""')}"`).join(', ');

      for (let offset = 0; offset < rows.length; offset += 100) {
        const batch = rows.slice(offset, offset + 100);
        const values = [];
        const valueGroups = batch.map((row) => {
          const group = insertColumns.map((column) => {
            values.push(row[column]);
            return `$${values.length}`;
          });
          return `(${group.join(', ')})`;
        });
        await client.query(
          `INSERT INTO public."${table}" (${quotedColumns}) VALUES ${valueGroups.join(', ')}`,
          values,
        );
      }
      console.log(`${table}: ${rows.length} registro(s)`);
    }

    for (const table of identityTables) {
      await client.query(`SELECT setval(
        pg_get_serial_sequence('public.${table}', 'id'),
        COALESCE((SELECT MAX(id) FROM public."${table}"), 1),
        EXISTS (SELECT 1 FROM public."${table}")
      )`);
    }
    await client.query('COMMIT');
    console.log('Importação concluída. O banco SQLite original não foi alterado.');
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (client) client.release();
    source.close();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Importação cancelada:', error.message);
  process.exitCode = 1;
});
