'use strict';
// Rotas de estudo complementares: quizzes, simulador, flashcards, avisos e resumo do perfil.
const crypto = require('node:crypto');
const { db, audit } = require('./db');
const { courses } = require('./content');
const { quizzes } = require('./quizzes');
const sim = require('./simulator');

const QUIZ_PASS = 70;
const TOTAL_MODULES = courses.reduce((n, c) => n + c.modules.length, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

const findModule = (cid, mid) => {
  const c = courses.find((x) => x.id === cid);
  const mod = c && c.modules.find((x) => x.id === mid);
  return c && mod ? { course: c, module: mod } : null;
};

const moduleExists = (cid, mid) => !!findModule(cid, mid);
const markDone = (userId, cid, mid) => db.prepare(
  'INSERT INTO progress (user_id, course_id, module_id, done_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, course_id, module_id) DO NOTHING')
  .run(userId, cid, mid, Date.now());

const cleanText = (s, max) => String(s || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const normalizeText = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function stringsIn(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .filter(([key]) => !['id', 't', 'kind'].includes(key))
      .flatMap(([, item]) => stringsIn(item));
  }
  return [];
}

function relatedFlashcards(course, module) {
  const cards = [];
  for (const block of module.blocks) {
    if (block.t !== 'table' || block.head[0] !== 'Termo') continue;
    for (const [term, def] of block.rows) cards.push({ term, def, source: course.title });
  }
  return cards.slice(0, 3);
}

async function scheduleQuizMisses(userId, cid, mid, results) {
  const now = Date.now();
  const save = db.prepare(`INSERT INTO quiz_review
    (user_id, course_id, module_id, question_index, due_at, interval_days, repetitions, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 0, ?)
    ON CONFLICT(user_id, course_id, module_id, question_index) DO UPDATE SET
      due_at = excluded.due_at, interval_days = 1, repetitions = 0, updated_at = excluded.updated_at`);
  for (const [index, result] of results.entries()) {
    if (!result.correct) await save.run(userId, cid, mid, index, now + DAY_MS, now);
  }
}

// Embaralha as alternativas numa ordem fixa por aluno, para a posição da resposta não virar padrão.
// perm[posiçãoExibida] = índiceOriginal. GET e POST usam a mesma ordem.
function perm(userId, key, n) {
  const h = crypto.createHash('sha256').update(`${userId}:${key}`).digest();
  const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) {
    const j = h[i % h.length] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function publicQuestions(questions, userId, prefix) {
  return questions.map((qq, i) => {
    const p = perm(userId, `${prefix}:${i}`, qq.options.length);
    return { q: qq.q, options: p.map((o) => qq.options[o]) };
  });
}

function gradeChoices(questions, answers, userId, prefix) {
  const arr = Array.isArray(answers) ? answers : [];
  let right = 0;
  const results = questions.map((qq, i) => {
    const p = perm(userId, `${prefix}:${i}`, qq.options.length);
    const chosen = Number.isInteger(arr[i]) && arr[i] >= 0 && arr[i] < p.length ? arr[i] : -1;
    const correct = chosen >= 0 && p[chosen] === qq.answer;
    if (correct) right++;
    return { chosen, correct, answer: p.indexOf(qq.answer), explain: qq.explain };
  });
  return { score: Math.round((right / questions.length) * 100), right, total: questions.length, results };
}

const upsertBest = {
  quiz: db.prepare(`INSERT INTO quiz_results (user_id, course_id, module_id, best, attempts, updated_at) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, course_id, module_id) DO UPDATE SET best = MAX(best, excluded.best), attempts = quiz_results.attempts + 1, updated_at = excluded.updated_at`),
  sim: db.prepare(`INSERT INTO sim_results (user_id, scenario_id, best, attempts, updated_at) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_id, scenario_id) DO UPDATE SET best = MAX(best, excluded.best), attempts = sim_results.attempts + 1, updated_at = excluded.updated_at`),
};

/** Retorna true se a rota foi tratada. */
async function handleExtras(ctx) {
  const { method, p, req, res, readJson, json, httpError, requireApproved, requireAdmin } = ctx;
  let m;

  // ---------- Resumo do perfil ----------
  if (method === 'GET' && p === '/api/me/overview') {
    const u = requireApproved();
    const row = await db.prepare('SELECT created_at, last_login_at FROM users WHERE id = ?').get(u.id);
    const q = await db.prepare('SELECT COUNT(*) AS n, ROUND(AVG(best)) AS avg FROM quiz_results WHERE user_id = ?').get(u.id);
    const s = await db.prepare('SELECT COUNT(*) AS n, ROUND(AVG(best)) AS avg FROM sim_results WHERE user_id = ?').get(u.id);
    const sessions = (await db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(u.id)).n;
    const goal = await db.prepare('SELECT weekly_modules FROM study_goals WHERE user_id = ?').get(u.id);
    const weekStart = Date.now() - 7 * DAY_MS;
    json(res, 200, {
      memberSince: row.created_at,
      lastLogin: row.last_login_at,
      modules: { done: (await db.prepare('SELECT COUNT(*) AS n FROM progress WHERE user_id = ?').get(u.id)).n, total: TOTAL_MODULES },
      quizzes: { done: q.n, total: Object.keys(quizzes).length, avg: q.avg },
      simulator: { done: s.n, total: sim.scenarios.length, avg: s.avg },
      activeSessions: sessions,
      goal: {
        target: goal ? goal.weekly_modules : 3,
        done: (await db.prepare('SELECT COUNT(*) AS n FROM progress WHERE user_id = ? AND done_at >= ?').get(u.id, weekStart)).n,
      },
    });
    return true;
  }

  // ---------- Busca no conteúdo publicado ----------
  if (method === 'GET' && p === '/api/study/search') {
    requireApproved();
    const query = new URL(req.url, 'http://localhost').searchParams.get('q') || '';
    const terms = normalizeText(cleanText(query, 100)).split(/\s+/).filter(Boolean);
    if (!terms.length || terms.some((term) => term.length < 2)) throw httpError(400, 'Digite pelo menos dois caracteres por termo.');
    const results = [];
    for (const course of courses) {
      for (const module of course.modules) {
        const content = stringsIn([module.title, module.lead, module.blocks]).join(' ');
        const normalized = normalizeText(content);
        if (terms.every((term) => normalized.includes(term))) {
          const matchAt = normalized.indexOf(terms[0]);
          const start = Math.max(0, matchAt - 70);
          results.push({
            courseId: course.id,
            courseTitle: course.title,
            moduleId: module.id,
            number: module.number,
            title: module.title,
            snippet: `${start ? '…' : ''}${content.replace(/\s+/g, ' ').trim().slice(start, start + 240)}${start + 240 < content.length ? '…' : ''}`,
          });
        }
        if (results.length >= 40) break;
      }
      if (results.length >= 40) break;
    }
    json(res, 200, { results });
    return true;
  }

  // ---------- Favoritos e notas privadas por módulo ----------
  if (method === 'GET' && p === '/api/me/saved') {
    const u = requireApproved();
    const rows = await db.prepare(`SELECT course_id, module_id, bookmarked, note, updated_at
      FROM module_notes WHERE user_id = ? AND (bookmarked = 1 OR note <> '')
      ORDER BY updated_at DESC`).all(u.id);
    const saved = rows.flatMap((row) => {
      const found = findModule(row.course_id, row.module_id);
      return found ? [{
        courseId: row.course_id, courseTitle: found.course.title,
        moduleId: row.module_id, moduleTitle: found.module.title,
        number: found.module.number, bookmarked: !!row.bookmarked, note: row.note, updatedAt: row.updated_at,
      }] : [];
    });
    json(res, 200, { saved });
    return true;
  }
  if ((m = p.match(/^\/api\/me\/modules\/([a-z0-9-]{1,64})\/([a-z0-9-]{1,64})$/))) {
    const u = requireApproved();
    const [, cid, mid] = m;
    if (!moduleExists(cid, mid)) throw httpError(404, 'Módulo não encontrado.');
    if (method === 'GET') {
      const row = await db.prepare(`SELECT bookmarked, note, updated_at FROM module_notes
        WHERE user_id = ? AND course_id = ? AND module_id = ?`).get(u.id, cid, mid);
      json(res, 200, { bookmarked: !!(row && row.bookmarked), note: row ? row.note : '', updatedAt: row ? row.updated_at : null });
      return true;
    }
    if (method === 'POST') {
      const { bookmarked, note } = await readJson(req);
      if (typeof bookmarked !== 'boolean' || typeof note !== 'string') throw httpError(400, 'Dados de anotação inválidos.');
      const text = cleanText(note, 4000);
      if (!bookmarked && !text) {
        await db.prepare('DELETE FROM module_notes WHERE user_id = ? AND course_id = ? AND module_id = ?').run(u.id, cid, mid);
      } else {
        await db.prepare(`INSERT INTO module_notes (user_id, course_id, module_id, bookmarked, note, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, course_id, module_id) DO UPDATE SET
            bookmarked = excluded.bookmarked, note = excluded.note, updated_at = excluded.updated_at`)
          .run(u.id, cid, mid, bookmarked ? 1 : 0, text, Date.now());
      }
      json(res, 200, { bookmarked, note: text });
      return true;
    }
  }

  // ---------- Metas semanais opcionais ----------
  if (method === 'POST' && p === '/api/me/goal') {
    const u = requireApproved();
    const { target } = await readJson(req);
    if (!Number.isInteger(target) || target < 0 || target > 20) throw httpError(400, 'Escolha uma meta entre 0 e 20 módulos.');
    await db.prepare(`INSERT INTO study_goals (user_id, weekly_modules, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET weekly_modules = excluded.weekly_modules, updated_at = excluded.updated_at`)
      .run(u.id, target, Date.now());
    json(res, 200, { target });
    return true;
  }

  // ---------- Revisão espaçada das questões erradas ----------
  if (method === 'GET' && p === '/api/me/review') {
    const u = requireApproved();
    const due = await db.prepare(`SELECT course_id, module_id, question_index, due_at
      FROM quiz_review WHERE user_id = ? AND due_at <= ? ORDER BY due_at`).all(u.id, Date.now());
    const items = due.flatMap((row) => {
      const found = findModule(row.course_id, row.module_id);
      const questions = quizzes[`${row.course_id}/${row.module_id}`];
      const question = questions && questions[row.question_index];
      if (!found || !question) return [];
      const order = perm(u.id, `quiz:${row.course_id}/${row.module_id}:${row.question_index}`, question.options.length);
      return [{
        courseId: row.course_id, courseTitle: found.course.title,
        moduleId: row.module_id, moduleTitle: found.module.title,
        questionIndex: row.question_index, dueAt: row.due_at,
        question: question.q, options: order.map((index) => question.options[index]),
        flashcards: relatedFlashcards(found.course, found.module),
      }];
    });
    json(res, 200, { items, dueCount: items.length });
    return true;
  }
  if (method === 'POST' && p === '/api/me/review') {
    const u = requireApproved();
    const { courseId, moduleId, questionIndex, answer } = await readJson(req);
    const questions = quizzes[`${courseId}/${moduleId}`];
    if (!moduleExists(courseId, moduleId) || !questions || !Number.isInteger(questionIndex) ||
        questionIndex < 0 || questionIndex >= questions.length) throw httpError(400, 'Questão de revisão inválida.');
    const question = questions[questionIndex];
    const order = perm(u.id, `quiz:${courseId}/${moduleId}:${questionIndex}`, question.options.length);
    if (!Number.isInteger(answer) || answer < 0 || answer >= order.length) throw httpError(400, 'Escolha uma resposta.');
    const correct = order[answer] === question.answer;
    const now = Date.now();
    const row = await db.prepare(`SELECT interval_days, repetitions FROM quiz_review
      WHERE user_id = ? AND course_id = ? AND module_id = ? AND question_index = ?`)
      .get(u.id, courseId, moduleId, questionIndex);
    if (correct) {
      const repetitions = row ? row.repetitions + 1 : 1;
      const interval = row ? Math.min(row.interval_days * 2, 30) : 1;
      await db.prepare(`INSERT INTO quiz_review
        (user_id, course_id, module_id, question_index, due_at, interval_days, repetitions, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, course_id, module_id, question_index) DO UPDATE SET
          due_at = excluded.due_at, interval_days = excluded.interval_days,
          repetitions = excluded.repetitions, updated_at = excluded.updated_at`)
        .run(u.id, courseId, moduleId, questionIndex, now + interval * DAY_MS, interval, repetitions, now);
    } else {
      await db.prepare(`INSERT INTO quiz_review
        (user_id, course_id, module_id, question_index, due_at, interval_days, repetitions, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, 0, ?)
        ON CONFLICT(user_id, course_id, module_id, question_index) DO UPDATE SET
          due_at = excluded.due_at, interval_days = 1, repetitions = 0, updated_at = excluded.updated_at`)
        .run(u.id, courseId, moduleId, questionIndex, now + DAY_MS, now);
    }
    json(res, 200, {
      correct,
      answer: order.indexOf(question.answer),
      explain: question.explain,
      nextReviewAt: now + (correct ? (row ? Math.min(row.interval_days * 2, 30) : 1) : 1) * DAY_MS,
    });
    return true;
  }

  // ---------- Quiz por módulo ----------
  if ((m = p.match(/^\/api\/quiz\/([a-z0-9-]{1,64})\/([a-z0-9-]{1,64})$/))) {
    const u = requireApproved();
    const [, cid, mid] = m;
    if (!moduleExists(cid, mid)) throw httpError(404, 'Módulo não encontrado.');
    const qs = quizzes[`${cid}/${mid}`];
    const key = `quiz:${cid}/${mid}`;
    if (method === 'GET') {
      const r = await db.prepare('SELECT best, attempts FROM quiz_results WHERE user_id = ? AND course_id = ? AND module_id = ?').get(u.id, cid, mid);
      json(res, 200, {
        questions: qs ? publicQuestions(qs, u.id, key) : null,
        best: r ? r.best : null, attempts: r ? r.attempts : 0, passMark: QUIZ_PASS,
      });
      return true;
    }
    if (method === 'POST') {
      if (!qs) throw httpError(404, 'Este módulo não tem questões.');
      const { answers } = await readJson(req);
      if (!Array.isArray(answers) || answers.length !== qs.length ||
          answers.some((answer, index) => !Number.isInteger(answer) || answer < 0 || answer >= qs[index].options.length)) {
        throw httpError(400, 'Responda todas as perguntas.');
      }
      const g = gradeChoices(qs, answers, u.id, key);
      await upsertBest.quiz.run(u.id, cid, mid, g.score, Date.now());
      await scheduleQuizMisses(u.id, cid, mid, g.results);
      const passed = g.score >= QUIZ_PASS;
      if (passed) await markDone(u.id, cid, mid);
      json(res, 200, { ...g, passed, passMark: QUIZ_PASS });
      return true;
    }
  }

  // ---------- Simulador ----------
  if (method === 'GET' && p === '/api/sim') {
    const u = requireApproved();
    const best = Object.fromEntries((await db.prepare('SELECT scenario_id, best FROM sim_results WHERE user_id = ?').all(u.id)).map((r) => [r.scenario_id, r.best]));
    json(res, 200, { scenarios: sim.scenarios.map((s) => ({ id: s.id, title: s.title, channel: s.channel, level: s.level, best: best[s.id] ?? null })) });
    return true;
  }
  if ((m = p.match(/^\/api\/sim\/([a-z0-9-]{1,64})$/))) {
    const u = requireApproved();
    const s = sim.scenarios.find((x) => x.id === m[1]);
    if (!s) throw httpError(404, 'Cenário não encontrado.');
    const order = perm(u.id, `sim:${s.id}`, s.decisions.length);
    if (method === 'GET') {
      const pub = sim.publicScenario(s);
      pub.decisions = order.map((o) => pub.decisions[o]);
      json(res, 200, { scenario: pub });
      return true;
    }
    if (method === 'POST') {
      const { selected, decision } = await readJson(req);
      if (!Number.isInteger(decision) || decision < 0 || decision >= order.length) throw httpError(400, 'Escolha uma conduta.');
      const g = sim.gradeScenario(s, selected, order[decision]);
      g.decisions = order.map((o) => g.decisions[o]);
      await upsertBest.sim.run(u.id, s.id, g.score, Date.now());
      json(res, 200, g);
      return true;
    }
  }

  // ---------- Flashcards (glossários das duas formações) ----------
  if (method === 'GET' && p === '/api/flashcards') {
    requireApproved();
    const seen = new Set();
    const cards = [];
    for (const c of courses) {
      for (const mod of c.modules) {
        for (const b of mod.blocks) {
          if (b.t !== 'table' || b.head[0] !== 'Termo') continue;
          for (const [term, def] of b.rows) {
            const k = term.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            cards.push({ term, def, source: c.title });
          }
        }
      }
    }
    json(res, 200, { cards });
    return true;
  }

  // ---------- Avisos ----------
  if (method === 'GET' && p === '/api/announcements') {
    requireApproved();
    json(res, 200, { announcements: await db.prepare(`
      SELECT a.id, a.at, a.author, COALESCE(u.nickname, '') AS author_nickname, a.title, a.body
        FROM announcements a LEFT JOIN users u ON u.username = a.author
       ORDER BY a.id DESC LIMIT 20`).all() });
    return true;
  }
  if (method === 'POST' && p === '/api/admin/announcements') {
    const admin = requireAdmin();
    const { title, body } = await readJson(req);
    const t = cleanText(title, 120);
    const b = cleanText(body, 2000);
    if (!t || !b) throw httpError(400, 'Preencha título e mensagem.');
    await db.prepare('INSERT INTO announcements (at, author, title, body) VALUES (?, ?, ?, ?)').run(Date.now(), admin.username, t, b);
    await audit(admin.username, 'publicou o aviso', t);
    json(res, 201, { ok: true });
    return true;
  }
  if (method === 'POST' && (m = p.match(/^\/api\/admin\/announcements\/(\d{1,10})\/delete$/))) {
    const admin = requireAdmin();
    const row = await db.prepare('SELECT title FROM announcements WHERE id = ?').get(Number(m[1]));
    if (!row) throw httpError(404, 'Aviso não encontrado.');
    await db.prepare('DELETE FROM announcements WHERE id = ?').run(Number(m[1]));
    await audit(admin.username, 'apagou o aviso', row.title);
    json(res, 200, { ok: true });
    return true;
  }

  return false;
}

module.exports = { handleExtras, QUIZ_PASS };
