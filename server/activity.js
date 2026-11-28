'use strict';
// Sessões e histórico de acesso: visão do próprio usuário e visão dos administradores,
// com sinais automáticos de possível compartilhamento de login.
const { db, audit, HISTORY_DAYS } = require('./db');
const auth = require('./auth');
const geo = require('./geo');

const ACTIVE_MS = 5 * 60 * 1000;       // "ativa agora": usada nos últimos 5 min
const CONCURRENT_MS = 30 * 60 * 1000;  // para "ao mesmo tempo": as duas usadas nos últimos 30 min
const MAX_SPEED_KMH = 800;             // mais rápido que um avião comercial = deslocamento impossível
const MIN_DISTANCE_KM = 300;           // ignora cidades vizinhas (imprecisão normal do IP)

const GEO_CREDIT = { text: 'Localização aproximada por DB-IP', url: 'https://db-ip.com' };

function distanceKm(a, b) {
  if (a.lat == null || b.lat == null) return 0;
  const R = 6371;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// "Longe o bastante para ser outra pessoa": por distância quando há coordenadas (base de cidade)
// ou por local diferente quando não há (base de país — países diferentes).
function farApart(a, b) {
  if (a.lat != null && b.lat != null) return distanceKm(a, b) >= MIN_DISTANCE_KM;
  return a.location && b.location && a.location !== b.location;
}
const gapText = (a, b) => (a.lat != null && b.lat != null ? ` (${Math.round(distanceKm(a, b))} km de distância)` : '');

const fmtDuration = (ms) => {
  const min = Math.round(ms / 60000);
  if (min < 1) return 'menos de 1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
};

async function listSessions(userId, currentHash) {
  const now = Date.now();
  return (await db.prepare(`SELECT token_hash, created_at, last_seen, expires_at, device, device_type, ip_masked, loc_label, loc_kind, lat, lon
                       FROM sessions WHERE user_id = ? ORDER BY last_seen DESC`).all(userId))
    .filter((s) => s.expires_at > now && now - s.last_seen <= auth.IDLE_MS)
    .map((s) => ({
      id: auth.publicSessionId(s.token_hash),
      current: s.token_hash === currentHash,
      device: s.device || 'Dispositivo desconhecido',
      deviceType: s.device_type || 'desconhecido',
      ip: s.ip_masked || 'desconhecido',
      location: s.loc_label || 'Local desconhecido',
      locationKind: s.loc_kind,
      createdAt: s.created_at,
      lastSeen: s.last_seen,
      expiresAt: Math.min(s.expires_at, s.last_seen + auth.IDLE_MS),
      active: now - s.last_seen < ACTIVE_MS,
      lat: s.lat, lon: s.lon,
    }));
}

async function listHistory(userId, limit = 200) {
  return (await db.prepare(`SELECT at, device, device_type, ip_masked, loc_label, loc_kind, lat, lon
                       FROM login_events WHERE user_id = ? AND at >= ? ORDER BY at DESC LIMIT ?`)
    .all(userId, Date.now() - HISTORY_DAYS * 86400000, limit))
    .map((e) => ({ at: e.at, device: e.device, deviceType: e.device_type, ip: e.ip_masked, location: e.loc_label, locationKind: e.loc_kind, lat: e.lat, lon: e.lon }));
}

/**
 * Sinais de que a conta pode estar sendo usada por mais de uma pessoa.
 * level: 'ok' | 'attention' | 'alert'. Sinais são pistas para conversar com o aluno, não prova.
 */
async function sharingSignals(userId, sessions, history) {
  sessions = sessions || await listSessions(userId, null);
  history = history || await listHistory(userId);
  const reasons = [];
  let level = 'ok';
  const raise = (l, text) => {
    reasons.push({ level: l, text });
    if (l === 'alert') level = 'alert';
    else if (level === 'ok') level = 'attention';
  };

  // 1) Sessões usadas ao mesmo tempo em lugares distantes.
  const now = Date.now();
  const recent = sessions.filter((s) => s.locationKind === 'geo' && now - s.lastSeen <= CONCURRENT_MS);
  outer: for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      if (farApart(recent[i], recent[j])) {
        raise('alert', `Sessões abertas ao mesmo tempo em ${recent[i].location} e ${recent[j].location}${gapText(recent[i], recent[j])}.`);
        break outer;
      }
    }
  }

  // 2) "Viagem impossível": duas entradas seguidas longe demais para o tempo entre elas.
  const geoEvents = history.filter((e) => e.locationKind === 'geo').sort((a, b) => a.at - b.at);
  for (let i = 1; i < geoEvents.length; i++) {
    const a = geoEvents[i - 1];
    const b = geoEvents[i];
    if (!farApart(a, b)) continue;
    const hours = Math.max((b.at - a.at) / 3600000, 1 / 60);
    const hasCoords = a.lat != null && b.lat != null;
    // Com coordenadas: rápido demais para a distância. Sem coordenadas (país): países diferentes em < 2h.
    const impossible = hasCoords ? distanceKm(a, b) / hours > MAX_SPEED_KMH : hours < 2;
    if (impossible) {
      raise('alert', `Entrada em ${a.location} e, ${fmtDuration(b.at - a.at)} depois, em ${b.location}${gapText(a, b)}.`);
      break;
    }
  }

  // 3) Muitas cidades ou dispositivos diferentes no período.
  const cities = new Set(geoEvents.map((e) => e.location));
  const devices = new Set(history.map((e) => e.device).filter(Boolean));
  if (cities.size >= 4) raise('attention', `${cities.size} locais diferentes nos últimos ${HISTORY_DAYS} dias.`);
  if (devices.size >= 4) raise('attention', `${devices.size} dispositivos diferentes nos últimos ${HISTORY_DAYS} dias.`);

  return { level, reasons, cities: cities.size, devices: devices.size, logins: history.length, activeSessions: sessions.length };
}

const strip = (s) => { const { lat, lon, ...rest } = s; return rest; }; // coordenadas não vão para a tela

// Conta com privacidade de acesso, vista por outra pessoa: tudo aparece como desconhecido.
const UNKNOWN = 'desconhecido';
const hideSession = (s) => ({
  id: s.id, current: false, device: 'Dispositivo desconhecido', deviceType: UNKNOWN, ip: UNKNOWN,
  location: 'Local desconhecido', locationKind: 'unknown', createdAt: null, lastSeen: null, expiresAt: null, active: false,
});
const hideEvent = () => ({ at: null, device: 'Dispositivo desconhecido', deviceType: UNKNOWN, ip: UNKNOWN, location: 'Local desconhecido', locationKind: 'unknown' });
const HIDDEN_SIGNALS = (activeSessions, logins = 0) => ({ level: 'ok', reasons: [], cities: 0, devices: 0, logins, activeSessions });

/** true quando quem está vendo não é o dono da conta e a conta pediu privacidade. */
const isHiddenFor = (target, viewerId) => !!target.hide_activity && target.id !== viewerId;

async function findSession(publicId) {
  if (!/^[0-9a-f]{16}$/.test(publicId)) return null;
  return db.prepare(`SELECT s.token_hash, s.user_id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
                      WHERE substr(s.token_hash, 1, 16) = ?`).get(publicId);
}

/** Retorna true se tratou a rota. */
async function handleActivity(ctx) {
  const { method, p, res, json, httpError, requireUser, requireAdmin, session } = ctx;
  let m;

  // ----- Minhas sessões -----
  if (method === 'GET' && p === '/api/me/sessions') {
    const u = requireUser();
    json(res, 200, {
      sessions: (await listSessions(u.id, session.tokenHash)).map(strip),
      history: (await listHistory(u.id, 15)).map(strip),
      historyDays: HISTORY_DAYS,
      geo: { ...geo.status(), credit: GEO_CREDIT },
    });
    return true;
  }
  if (method === 'POST' && (m = p.match(/^\/api\/me\/sessions\/([0-9a-f]{16})\/revoke$/))) {
    const u = requireUser();
    const s = await findSession(m[1]);
    if (!s || s.user_id !== u.id) throw httpError(404, 'Sessão não encontrada.');
    if (s.token_hash === session.tokenHash) throw httpError(400, 'Esta é a sessão atual. Use "Sair" para encerrá-la.');
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
    await audit(u.username, 'encerrou uma das próprias sessões', null);
    json(res, 200, { ok: true });
    return true;
  }

  // ----- Administradores: atividade de uma conta -----
  if (method === 'GET' && (m = p.match(/^\/api\/admin\/users\/(\d{1,10})\/activity$/))) {
    const viewer = requireAdmin();
    const target = await db.prepare('SELECT id, username, nickname, role, status, created_at, last_login_at, hide_activity FROM users WHERE id = ?').get(Number(m[1]));
    if (!target) throw httpError(404, 'Usuário não encontrado.');
    const sessions = await listSessions(target.id, session.tokenHash);
    const history = await listHistory(target.id);
    const hidden = isHiddenFor(target, viewer.id);
    const { hide_activity: _omit, ...publicUser } = target;
    if (hidden) publicUser.last_login_at = null;
    json(res, 200, {
      user: publicUser,
      signals: hidden ? HIDDEN_SIGNALS(sessions.length, history.length) : await sharingSignals(target.id, sessions, history),
      sessions: hidden ? sessions.map(hideSession) : sessions.map(strip),
      history: hidden ? history.map(hideEvent) : history.map(strip),
      historyDays: HISTORY_DAYS,
      geo: { ...geo.status(), credit: GEO_CREDIT },
    });
    return true;
  }
  if (method === 'POST' && (m = p.match(/^\/api\/admin\/users\/(\d{1,10})\/sessions\/revoke$/))) {
    const admin = requireAdmin();
    const target = await db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(Number(m[1]));
    if (!target) throw httpError(404, 'Usuário não encontrado.');
    if (target.role === 'admin') throw httpError(403, 'Sessões de administradores só podem ser encerradas pelo próprio administrador.');
    await auth.destroyUserSessions(target.id);
    await audit(admin.username, 'encerrou todas as sessões de', target.username);
    json(res, 200, { ok: true });
    return true;
  }
  if (method === 'POST' && (m = p.match(/^\/api\/admin\/sessions\/([0-9a-f]{16})\/revoke$/))) {
    const admin = requireAdmin();
    const s = await findSession(m[1]);
    if (!s) throw httpError(404, 'Sessão não encontrada.');
    if (s.role === 'admin') throw httpError(403, 'Sessões de administradores só podem ser encerradas pelo próprio administrador.');
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
    await audit(admin.username, 'encerrou uma sessão de', s.username);
    json(res, 200, { ok: true });
    return true;
  }

  return false;
}

module.exports = { handleActivity, sharingSignals, isHiddenFor, HIDDEN_SIGNALS };
