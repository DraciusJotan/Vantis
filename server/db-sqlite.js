'use strict';
// Banco SQLite local embutido no Node; PostgreSQL usa o adaptador separado.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.VANTIS_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const db = new DatabaseSync(path.join(DATA_DIR, 'vantis.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA secure_delete = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash     TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'student' CHECK (role IN ('admin','student')),
    status        TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','revoked')),
    note          TEXT    NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    approved_at   INTEGER,
    approved_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    last_login_at INTEGER,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until  INTEGER NOT NULL DEFAULT 0
  );

  -- Guardamos apenas o HASH do token de sessão: um vazamento do banco não entrega sessões válidas.
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT    PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    last_seen   INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS progress (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT    NOT NULL,
    module_id TEXT    NOT NULL,
    done_at   INTEGER NOT NULL,
    PRIMARY KEY (user_id, course_id, module_id)
  );

  CREATE TABLE IF NOT EXISTS module_notes (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id  TEXT    NOT NULL,
    module_id  TEXT    NOT NULL,
    bookmarked INTEGER NOT NULL DEFAULT 0 CHECK (bookmarked IN (0,1)),
    note       TEXT    NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, course_id, module_id)
  );

  CREATE TABLE IF NOT EXISTS study_goals (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    weekly_modules INTEGER NOT NULL DEFAULT 3 CHECK (weekly_modules BETWEEN 0 AND 20),
    updated_at     INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS quiz_results (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id  TEXT    NOT NULL,
    module_id  TEXT    NOT NULL,
    best       INTEGER NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, course_id, module_id)
  );

  CREATE TABLE IF NOT EXISTS quiz_review (
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id     TEXT    NOT NULL,
    module_id     TEXT    NOT NULL,
    question_index INTEGER NOT NULL,
    due_at        INTEGER NOT NULL,
    interval_days INTEGER NOT NULL DEFAULT 1,
    repetitions   INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL,
    PRIMARY KEY (user_id, course_id, module_id, question_index)
  );
  CREATE INDEX IF NOT EXISTS idx_quiz_review_due ON quiz_review(user_id, due_at);

  CREATE TABLE IF NOT EXISTS sim_results (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scenario_id TEXT    NOT NULL,
    best        INTEGER NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 1,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, scenario_id)
  );

  -- Prova final e certificados foram removidos do produto: apaga as tabelas antigas, se existirem.
  DROP TABLE IF EXISTS exam_results;
  DROP TABLE IF EXISTS certificates;

  -- Progresso do laboratório prático de pentest (uma linha por tarefa concluída).
  CREATE TABLE IF NOT EXISTS lab_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lab_id  TEXT    NOT NULL,
    task_id TEXT    NOT NULL,
    done_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, lab_id, task_id)
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    at     INTEGER NOT NULL,
    author TEXT    NOT NULL,
    title  TEXT    NOT NULL,
    body   TEXT    NOT NULL
  );

  -- Trilha de auditoria (sem IPs ou dados pessoais além do nome de usuário).
  CREATE TABLE IF NOT EXISTS audit (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    at        INTEGER NOT NULL,
    actor     TEXT,
    action    TEXT    NOT NULL,
    target    TEXT
  );
`);

// Migrações simples: adiciona colunas que ainda não existem.
function addColumn(table, name, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  }
}
// Apelido opcional (o nome de usuário nunca muda e continua sempre visível).
addColumn('users', 'nickname', "TEXT NOT NULL DEFAULT ''");
// Privacidade de acesso: quando 1, outras pessoas (inclusive admins) veem dispositivo, local, IP e horários
// desta conta como "desconhecido". Só a própria conta vê os dados reais. Ligado apenas pelo terminal.
addColumn('users', 'hide_activity', 'INTEGER NOT NULL DEFAULT 0');
// Banimento: quando 1, a conta não entra nem aparece, e novas solicitações do mesmo IP de
// cadastro são recusadas. reg_ip_hash guarda só um HMAC do IP usado no cadastro (nunca o IP cru),
// para barrar a criação de "outra conta" pela mesma origem.
addColumn('users', 'banned', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'reg_ip_hash', 'TEXT');
// Foto de perfil opcional, guardada como data URL (imagem já recortada/comprimida no navegador).
addColumn('users', 'avatar', 'TEXT');
// Contexto de cada sessão. O IP NÃO é guardado: só a versão mascarada e o local aproximado.
addColumn('sessions', 'device', "TEXT NOT NULL DEFAULT ''");
addColumn('sessions', 'device_type', "TEXT NOT NULL DEFAULT ''");
addColumn('sessions', 'ip_masked', "TEXT NOT NULL DEFAULT ''");
addColumn('sessions', 'loc_label', "TEXT NOT NULL DEFAULT ''");
addColumn('sessions', 'loc_kind', "TEXT NOT NULL DEFAULT 'unknown'");
addColumn('sessions', 'lat', 'REAL');
addColumn('sessions', 'lon', 'REAL');

// Histórico de entradas (mantido por 30 dias) para detectar contas compartilhadas.
db.exec(`
  CREATE TABLE IF NOT EXISTS login_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at          INTEGER NOT NULL,
    device      TEXT    NOT NULL,
    device_type TEXT    NOT NULL,
    ip_masked   TEXT    NOT NULL,
    loc_label   TEXT    NOT NULL,
    loc_kind    TEXT    NOT NULL,
    lat         REAL,
    lon         REAL
  );
  CREATE INDEX IF NOT EXISTS idx_login_events_user ON login_events(user_id, at);
`);
const HISTORY_DAYS = 30;
function purgeOldLoginEvents() {
  db.prepare('DELETE FROM login_events WHERE at < ?').run(Date.now() - HISTORY_DAYS * 86400000);
}
purgeOldLoginEvents();

function audit(actor, action, target) {
  db.prepare('INSERT INTO audit (at, actor, action, target) VALUES (?, ?, ?, ?)')
    .run(Date.now(), actor || null, action, target || null);
}

module.exports = {
  db, audit, purgeOldLoginEvents, HISTORY_DAYS,
  isPostgres: false,
  ready: () => Promise.resolve(),
  close: () => db.close(),
};
