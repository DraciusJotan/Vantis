'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { db, audit, purgeOldLoginEvents, ready, isPostgres } = require('./db');
const auth = require('./auth');
const { courses } = require('./content');
const { quizzes } = require('./quizzes');
const { handleExtras } = require('./extras');
const { handleActivity, sharingSignals, isHiddenFor, HIDDEN_SIGNALS } = require('./activity');
const { handleLabs } = require('./labs');
const geo = require('./geo');
const device = require('./device');

// Contexto de uma nova sessão: dispositivo, IP mascarado e local aproximado (o IP completo não é guardado).
function sessionMeta(req, ip) {
  const d = device.describe(req.headers['user-agent']);
  return { device: d.label, device_type: d.type, ip_masked: geo.maskIp(ip), loc: geo.lookup(ip) };
}

const PORT = Number(process.env.PORT) || 3000;
const PROD = process.env.NODE_ENV === 'production';
// Em produção / Render, escuta em 0.0.0.0 (acessível pelo proxy). Local continua em 127.0.0.1.
const HOST = process.env.HOST || (PROD || process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Em produção (atrás de HTTPS) o cookie usa o prefixo __Host-, que exige Secure e impede sobrescrita por subdomínios.
const COOKIE = PROD ? '__Host-vantis' : 'vantis_sid';
const MAX_BODY = 16 * 1024;

// ---------- Arquivos estáticos (somente os listados; nada de navegar por pastas) ----------
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/vantis.webp': ['vantis.webp', 'image/webp'],
  '/backdrop.svg': ['backdrop.svg', 'image/svg+xml'],
  '/backdrops/city.svg': ['backdrops/city.svg', 'image/svg+xml'],
  '/backdrops/mountain.svg': ['backdrops/mountain.svg', 'image/svg+xml'],
  '/backdrops/lowpoly.svg': ['backdrops/lowpoly.svg', 'image/svg+xml'],
  '/backdrops/facets.svg': ['backdrops/facets.svg', 'image/svg+xml'],
  '/backdrops/burst.svg': ['backdrops/burst.svg', 'image/svg+xml'],
  '/backdrops/ribbons.svg': ['backdrops/ribbons.svg', 'image/svg+xml'],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'",
    "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
};
if (PROD) SECURITY_HEADERS['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';

// ---------- Helpers ----------
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function json(res, status, obj, extra = {}) {
  send(res, status, JSON.stringify(obj), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extra,
  });
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(token, maxAgeSec) {
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`];
  if (PROD) attrs.push('Secure');
  return attrs.join('; ');
}

function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function readJson(req, maxBytes = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '');
    if (!ct.startsWith('application/json')) return reject(Object.assign(new Error('Tipo de conteúdo inválido.'), { status: 415 }));
    let parsed;
    try { parsed = req.body; } catch { return reject(Object.assign(new Error('JSON inválido.'), { status: 400 })); }
    if (parsed !== undefined) {
      const size = Buffer.byteLength(Buffer.isBuffer(parsed)
        ? parsed
        : typeof parsed === 'string' ? parsed : JSON.stringify(parsed) || '');
      if (size > maxBytes) return reject(Object.assign(new Error('Requisição muito grande.'), { status: 413 }));
      if (Buffer.isBuffer(parsed)) {
        try { parsed = JSON.parse(parsed.toString('utf8')); }
        catch { return reject(Object.assign(new Error('JSON inválido.'), { status: 400 })); }
      }
      return resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { reject(Object.assign(new Error('Requisição muito grande.'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch { reject(Object.assign(new Error('JSON inválido.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const httpError = (status, message) => Object.assign(new Error(message), { status });

// ---------- Limites de tentativa ----------
const loginIpLimiter = new auth.RateLimiter(10, 15 * 60 * 1000, 'login');
const registerIpLimiter = new auth.RateLimiter(5, 60 * 60 * 1000, 'register');
// Em memória: o limite geral da API não precisa de precisão entre instâncias e não deve
// custar uma ida ao banco em toda requisição. O login/registro seguem no banco.
const apiIpLimiter = new auth.RateLimiter(300, 60 * 1000, 'api', true);
let nextPostgresMaintenance = 0;

async function maintainPostgres() {
  const now = Date.now();
  if (!isPostgres || now < nextPostgresMaintenance) return;
  nextPostgresMaintenance = now + 10 * 60 * 1000;
  try {
    await purgeOldLoginEvents();
    await auth.purgeExpiredSessions();
  } catch (error) {
    nextPostgresMaintenance = 0;
    throw error;
  }
}

const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

// ---------- Conteúdo ----------
async function courseIndex(userId) {
  // As duas consultas são independentes: rodam em paralelo (uma ida à rede em vez de duas).
  const [progressRows, quizRows] = await Promise.all([
    db.prepare('SELECT course_id, module_id FROM progress WHERE user_id = ?').all(userId),
    db.prepare('SELECT course_id, module_id, best FROM quiz_results WHERE user_id = ?').all(userId),
  ]);
  const done = new Set(progressRows.map((r) => `${r.course_id}/${r.module_id}`));
  const best = Object.fromEntries(quizRows.map((r) => [`${r.course_id}/${r.module_id}`, r.best]));
  return courses.map((c) => ({
    id: c.id, title: c.title, subtitle: c.subtitle, tag: c.tag,
    modules: c.modules.map((m) => {
      const key = `${c.id}/${m.id}`;
      return { id: m.id, number: m.number, title: m.title, done: done.has(key), hasQuiz: !!quizzes[key], quizBest: best[key] ?? null };
    }),
  }));
}

function findModule(courseId, moduleId) {
  const c = courses.find((x) => x.id === courseId);
  const m = c && c.modules.find((x) => x.id === moduleId);
  return c && m ? { c, m } : null;
}

// ---------- Rotas da API ----------
async function handleApi(req, res, url, ctx) {
  const { method } = req;
  const p = url.pathname;

  // Proteção CSRF: toda requisição que altera estado precisa do cabeçalho customizado
  // (formulários de outros sites não conseguem enviá-lo) + cookie SameSite=Strict.
  if (method !== 'GET' && req.headers['x-vantis'] !== '1') throw httpError(403, 'Requisição recusada.');

  const user = ctx.session && ctx.session.user;
  const requireUser = () => { if (!user) throw httpError(401, 'Faça login para continuar.'); return user; };
  const requireApproved = () => {
    const u = requireUser();
    if (u.status !== 'approved') throw httpError(403, 'Seu acesso ainda não foi liberado.');
    return u;
  };
  const requireAdmin = () => {
    const u = requireApproved();
    if (u.role !== 'admin') throw httpError(403, 'Acesso restrito aos administradores.');
    return u;
  };

  // --- Autenticação ---
  if (method === 'POST' && p === '/api/register') {
    if (!(await registerIpLimiter.hit(ctx.ip))) throw httpError(429, 'Muitas solicitações. Tente novamente mais tarde.');
    const { username, password, note } = await readJson(req);
    if (!auth.validateUsername(username)) throw httpError(400, 'Usuário deve ter 3–32 caracteres: letras, números, ponto, hífen ou sublinhado.');
    const pwErr = auth.validatePassword(password);
    if (pwErr) throw httpError(400, pwErr);
    const cleanNote = String(note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    // Barra novas solicitações vindas de uma origem já banida (mesmo que com outro nome de usuário).
    const regIpHash = auth.ipFingerprint(ctx.ip);
    if (await db.prepare('SELECT 1 FROM users WHERE banned = 1 AND reg_ip_hash = ?').get(regIpHash)) {
      throw httpError(403, 'Não foi possível concluir a solicitação de acesso.');
    }
    const hash = await auth.hashPassword(password);
    try {
      await db.prepare('INSERT INTO users (username, pass_hash, note, created_at, reg_ip_hash) VALUES (?, ?, ?, ?, ?)')
        .run(username, hash, cleanNote, Date.now(), regIpHash);
    } catch (e) {
      if (e.code === '23505' || String(e.message).includes('UNIQUE')) throw httpError(409, 'Este nome de usuário não está disponível.');
      throw e;
    }
    await audit(username, 'solicitou acesso', null);
    return json(res, 201, { ok: true });
  }

  if (method === 'POST' && p === '/api/login') {
    if (!(await loginIpLimiter.hit(ctx.ip))) throw httpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const { username, password } = await readJson(req);
    const generic = httpError(401, 'Usuário ou senha incorretos.');
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 128) throw generic;
    if (!auth.validateUsername(username)) throw httpError(400, 'Usuário deve ter 3–32 caracteres: letras, números, ponto, hífen ou sublinhado.');
    const row = await db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const now = Date.now();
    // Usuário inexistente: avisamos que é um primeiro acesso para o site oferecer a solicitação.
    // (Nomes de usuário já são públicos dentro do site; o limite por IP continua valendo.)
    if (!row) return json(res, 200, { newUser: true });
    if (row.locked_until > now) {
      await auth.verifyPassword(password, await auth.dummyHash());
      throw httpError(429, 'Conta temporariamente bloqueada por tentativas incorretas. Tente mais tarde.');
    }
    const ok = await auth.verifyPassword(password, row.pass_hash);
    if (!ok) {
      const fails = row.failed_logins + 1;
      const lock = fails >= MAX_FAILS ? now + LOCK_MS : 0;
      await db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .run(lock ? 0 : fails, lock, row.id);
      if (lock) await audit(row.username, 'conta bloqueada temporariamente', null);
      throw generic;
    }
    if (row.banned) throw httpError(403, 'Este acesso foi bloqueado.');
    if (row.status === 'revoked') throw httpError(403, 'Este acesso foi revogado. Fale com um administrador.');
    await db.prepare('UPDATE users SET failed_logins = 0, locked_until = 0, last_login_at = ? WHERE id = ?').run(now, row.id);
    // Rotaciona a sessão: qualquer sessão anterior neste navegador é descartada.
    await auth.destroySession(ctx.token);
    const token = await auth.createSession(row.id, sessionMeta(req, ctx.ip), true);
    return json(res, 200, { user: { username: row.username, nickname: row.nickname, role: row.role, status: row.status } },
      { 'Set-Cookie': sessionCookie(token, 12 * 60 * 60) });
  }

  // Encerra as sessões desta conta em todos os navegadores (inclusive este).
  if (method === 'POST' && p === '/api/me/logout-all') {
    const u = requireUser();
    await auth.destroyUserSessions(u.id);
    await audit(u.username, 'encerrou todas as sessões', null);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (method === 'POST' && p === '/api/logout') {
    await auth.destroySession(ctx.token);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (method === 'GET' && p === '/api/me') {
    if (!user) return json(res, 200, { user: null });
    const prof = await db.prepare('SELECT avatar FROM users WHERE id = ?').get(user.id);
    return json(res, 200, { user: { username: user.username, nickname: user.nickname, role: user.role, status: user.status, avatar: prof ? prof.avatar : null } });
  }

  // Foto de perfil: a imagem já chega recortada e comprimida do navegador, como data URL.
  if (method === 'POST' && p === '/api/me/avatar') {
    const u = requireUser();
    const { avatar } = await readJson(req, 256 * 1024);
    if (typeof avatar !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar)) {
      throw httpError(400, 'Imagem inválida. Envie um PNG, JPG ou WebP.');
    }
    if (avatar.length > 200 * 1024) throw httpError(413, 'A imagem ficou grande demais. Tente outra.');
    await db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, u.id);
    await audit(u.username, 'atualizou a foto de perfil', null);
    return json(res, 200, { avatar });
  }
  if (method === 'POST' && p === '/api/me/avatar/remove') {
    const u = requireUser();
    await db.prepare('UPDATE users SET avatar = NULL WHERE id = ?').run(u.id);
    await audit(u.username, 'removeu a foto de perfil', null);
    return json(res, 200, { ok: true });
  }

  // Apelido: opcional e alterável. O nome de usuário NÃO pode ser alterado e continua sempre visível.
  if (method === 'POST' && p === '/api/me/nickname') {
    const u = requireUser();
    const { nickname } = await readJson(req);
    const nick = String(nickname || '').normalize('NFC').replace(/\s+/g, ' ').trim();
    if (nick && !/^[\p{L}\p{N} ._-]{2,32}$/u.test(nick)) {
      throw httpError(400, 'O apelido deve ter 2–32 caracteres: letras, números, espaço, ponto, hífen ou sublinhado.');
    }
    // Evita se passar por outra pessoa usando o nome de usuário dela como apelido.
    if (nick && await db.prepare('SELECT 1 FROM users WHERE username = ? AND id <> ?').get(nick, u.id)) {
      throw httpError(400, 'Este apelido é o nome de usuário de outra pessoa. Escolha outro.');
    }
    await db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nick, u.id);
    await audit(u.username, nick ? 'definiu o apelido' : 'removeu o apelido', nick || null);
    return json(res, 200, { nickname: nick });
  }

  if (method === 'POST' && p === '/api/me/password') {
    const u = requireUser();
    const { current, next } = await readJson(req);
    const row = await db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(u.id);
    if (typeof current !== 'string' || !(await auth.verifyPassword(current, row.pass_hash))) throw httpError(400, 'Senha atual incorreta.');
    const pwErr = auth.validatePassword(next);
    if (pwErr) throw httpError(400, pwErr);
    await db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(await auth.hashPassword(next), u.id);
    // Encerra todas as outras sessões e emite uma nova.
    await auth.destroyUserSessions(u.id);
    const token = await auth.createSession(u.id, sessionMeta(req, ctx.ip));
    await audit(u.username, 'alterou a própria senha', null);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, 12 * 60 * 60) });
  }

  // --- Conteúdo de estudo (somente usuários aprovados) ---
  if (method === 'GET' && p === '/api/courses') {
    const u = requireApproved();
    return json(res, 200, { courses: await courseIndex(u.id) });
  }

  let m = p.match(/^\/api\/courses\/([a-z0-9-]{1,64})\/modules\/([a-z0-9-]{1,64})$/);
  if (method === 'GET' && m) {
    const u = requireApproved();
    const found = findModule(m[1], m[2]);
    if (!found) throw httpError(404, 'Módulo não encontrado.');
    const { c, m: mod } = found;
    const idx = c.modules.indexOf(mod);
    const done = !!(await db.prepare('SELECT 1 FROM progress WHERE user_id = ? AND course_id = ? AND module_id = ?').get(u.id, c.id, mod.id));
    return json(res, 200, {
      course: { id: c.id, title: c.title },
      module: { id: mod.id, number: mod.number, title: mod.title, lead: mod.lead || '', blocks: mod.blocks },
      prev: idx > 0 ? { id: c.modules[idx - 1].id, title: c.modules[idx - 1].title } : null,
      next: idx < c.modules.length - 1 ? { id: c.modules[idx + 1].id, title: c.modules[idx + 1].title } : null,
      done,
      hasQuiz: !!quizzes[`${c.id}/${mod.id}`],
    });
  }

  if (method === 'POST' && p === '/api/progress') {
    const u = requireApproved();
    const { courseId, moduleId, done } = await readJson(req);
    if (!findModule(courseId, moduleId)) throw httpError(400, 'Módulo inválido.');
    if (done) {
      await db.prepare(`INSERT INTO progress (user_id, course_id, module_id, done_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, course_id, module_id) DO UPDATE SET done_at = excluded.done_at`)
        .run(u.id, courseId, moduleId, Date.now());
    } else {
      await db.prepare('DELETE FROM progress WHERE user_id = ? AND course_id = ? AND module_id = ?').run(u.id, courseId, moduleId);
    }
    return json(res, 200, { ok: true });
  }

  // --- Painel administrativo ---
  if (method === 'GET' && p === '/api/admin/users') {
    const viewer = requireAdmin();
    const totalModules = courses.reduce((n, c) => n + c.modules.length, 0);
    const rows = await db.prepare(`
      SELECT u.id, u.username, u.nickname, u.role, u.status, u.note, u.created_at, u.approved_at, u.last_login_at, u.hide_activity, u.banned,
             a.username AS approved_by,
             (SELECT COUNT(*) FROM progress p WHERE p.user_id = u.id) AS modules_done,
             (SELECT ROUND(AVG(best)) FROM quiz_results q WHERE q.user_id = u.id) AS quiz_avg,
             (SELECT COUNT(*) FROM quiz_results q WHERE q.user_id = u.id) AS quizzes_done,
             (SELECT COUNT(*) FROM sim_results s WHERE s.user_id = u.id) AS sims_done
        FROM users u LEFT JOIN users a ON a.id = u.approved_by
       ORDER BY CASE u.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, u.created_at DESC`).all();
    // Sinais de compartilhamento de cada usuário em paralelo (em vez de um a um).
    const signals = await Promise.all(rows.map((r) => sharingSignals(r.id)));
    rows.forEach((r, i) => {
      const s = signals[i];
      if (isHiddenFor(r, viewer.id)) {
        r.last_login_at = null;
        r.signals = HIDDEN_SIGNALS(s.activeSessions);
      } else {
        r.signals = { level: s.level, activeSessions: s.activeSessions, cities: s.cities, devices: s.devices };
      }
      delete r.hide_activity; // a existência da opção não é exposta
    });
    return json(res, 200, { users: rows, totalModules });
  }

  m = p.match(/^\/api\/admin\/users\/(\d{1,10})\/(approve|revoke|delete|reject|ban|unban)$/);
  if (method === 'POST' && m) {
    const admin = requireAdmin();
    const target = await db.prepare('SELECT id, username, role, status FROM users WHERE id = ?').get(Number(m[1]));
    if (!target) throw httpError(404, 'Usuário não encontrado.');
    if (target.role === 'admin') throw httpError(403, 'Administradores só podem ser gerenciados pela linha de comando do servidor.');
    const action = m[2];
    if (action === 'approve') {
      await db.prepare("UPDATE users SET status = 'approved', approved_at = ?, approved_by = ?, banned = 0 WHERE id = ?").run(Date.now(), admin.id, target.id);
      await audit(admin.username, 'liberou o acesso de', target.username);
    } else if (action === 'revoke') {
      await db.prepare("UPDATE users SET status = 'revoked' WHERE id = ?").run(target.id);
      await auth.destroyUserSessions(target.id);
      await audit(admin.username, 'revogou o acesso de', target.username);
    } else if (action === 'reject') {
      // Recusa simples: apaga a solicitação. A pessoa pode pedir de novo.
      await db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
      await audit(admin.username, 'recusou o acesso de', target.username);
    } else if (action === 'ban') {
      // Banir: a conta não entra mais e novos cadastros do mesmo IP de origem são recusados.
      await db.prepare('UPDATE users SET banned = 1 WHERE id = ?').run(target.id);
      await auth.destroyUserSessions(target.id);
      await audit(admin.username, 'baniu', target.username);
    } else if (action === 'unban') {
      await db.prepare('UPDATE users SET banned = 0 WHERE id = ?').run(target.id);
      await audit(admin.username, 'removeu o banimento de', target.username);
    } else {
      await db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
      await audit(admin.username, 'excluiu a conta de', target.username);
    }
    return json(res, 200, { ok: true });
  }

  if (method === 'GET' && p === '/api/admin/audit') {
    requireAdmin();
    const rows = await db.prepare('SELECT at, actor, action, target FROM audit ORDER BY id DESC LIMIT 100').all();
    return json(res, 200, { events: rows });
  }

  if (method === 'POST' && p === '/api/admin/rate-limits/clear') {
    const admin = requireAdmin();
    loginIpLimiter.clear();
    registerIpLimiter.clear();
    apiIpLimiter.clear();
    if (isPostgres) await db.prepare('DELETE FROM rate_limits').run();
    await audit(admin.username, 'zerou o limitador de tentativas', null);
    return json(res, 200, { ok: true });
  }

  if (await handleExtras({ method, p, req, res, readJson, json, httpError, requireApproved, requireAdmin })) return;
  if (await handleActivity({ method, p, req, res, json, httpError, requireUser, requireAdmin, session: ctx.session })) return;
  if (await handleLabs({ method, p, req, res, readJson, json, httpError, requireApproved })) return;

  throw httpError(404, 'Rota não encontrada.');
}

// ---------- Servidor ----------
async function handler(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, 'Bad request'); }

  try {
    if (url.pathname.startsWith('/api/')) {
      await maintainPostgres();
      const ip = clientIp(req);
      if (!(await apiIpLimiter.hit(ip))) throw httpError(429, 'Muitas requisições. Aguarde um instante.');
      const token = parseCookies(req)[COOKIE];
      const session = await auth.getSession(token);
      if (session && session.needsMeta) await auth.fillSessionMeta(session.tokenHash, sessionMeta(req, ip));
      return await handleApi(req, res, url, { ip, token, session });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const entry = STATIC[url.pathname];
    if (!entry) return send(res, 404, 'Não encontrado', { 'Content-Type': 'text/plain; charset=utf-8' });
    const body = fs.readFileSync(path.join(PUBLIC_DIR, entry[0]));
    return send(res, 200, req.method === 'HEAD' ? undefined : body, {
      'Content-Type': entry[1],
      'Cache-Control': 'no-cache',
    });
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    return json(res, status, { error: status === 500 ? 'Erro interno.' : err.message });
  }
}

if (require.main === module) {
  const server = http.createServer(handler);
  server.headersTimeout = 15000;
  server.requestTimeout = 20000;

  async function start() {
    await ready();
    if (process.env.VERCEL !== '1') geo.start();
    setInterval(async () => {
      try {
        loginIpLimiter.sweep();
        registerIpLimiter.sweep();
        apiIpLimiter.sweep();
        await purgeOldLoginEvents();
        await auth.purgeExpiredSessions();
      } catch (error) {
        console.error('[maintenance] falha na limpeza periódica:', error.message);
      }
    }, 10 * 60 * 1000).unref();
    server.listen(PORT, HOST, async () => {
      const admins = (await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get()).n;
      console.log(`VANTIS rodando em http://${HOST}:${PORT} (${PROD ? 'produção' : 'desenvolvimento'})`);
      if (!admins) console.log('Nenhum administrador cadastrado. Crie um com:  npm run admin -- create <usuario>');
    });
  }

  start().catch((error) => {
    console.error('Não foi possível iniciar o VANTIS:', error);
    server.close();
    process.exitCode = 1;
  });
}

module.exports = { handler, courseIndex, ready };
