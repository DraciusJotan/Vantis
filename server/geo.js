'use strict';
// Localização aproximada por IP, 100% local (nenhum IP é enviado a terceiros).
// Base: "IP to City Lite" da DB-IP (https://db-ip.com), licença CC BY 4.0 — exige crédito na interface.
// O servidor verifica sozinho, a cada 12h, se existe versão nova do mês e se atualiza em segundo plano.
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const { Worker } = require('node:worker_threads');
// node:sqlite é experimental e pode não estar disponível (ex.: serverless/Vercel).
// A geolocalização é opcional: sem sqlite, o módulo simplesmente não localiza (nenhum erro).
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch { console.warn('[geo] node:sqlite indisponível — localização por IP desativada neste ambiente.'); }

const DATA_DIR = process.env.VANTIS_DATA_DIR || path.join(__dirname, '..', 'data');
const GEO_FILE = path.join(DATA_DIR, 'geo.db');
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
// Nível da base: 'country' (4,6 MB — leve, funciona em host grátis, mostra o país) é o padrão;
// 'city' (86 MB — mostra a cidade) só compensa onde há disco persistente.
const LEVEL = process.env.VANTIS_GEO_LEVEL === 'city' ? 'city' : 'country';
const OFFSET64 = 1n << 63n;
const regionNames = new Intl.DisplayNames(['pt-BR'], { type: 'region' });

let db = null;
let stmts = null;
let version = null;
let loadedLevel = null; // nível da base atualmente carregada
let updating = false;

function open() {
  if (!DatabaseSync || !fs.existsSync(GEO_FILE)) return;
  try {
    db = new DatabaseSync(GEO_FILE, { readOnly: true });
    stmts = {
      v4: db.prepare('SELECT start, end, loc FROM v4 WHERE start <= ? ORDER BY start DESC LIMIT 1'),
      v6: db.prepare('SELECT start, end, loc FROM v6 WHERE start <= ? ORDER BY start DESC LIMIT 1'),
      loc: db.prepare('SELECT cc, region, city, lat, lon FROM loc WHERE id = ?'),
    };
    stmts.v6.setReadBigInts(true);
    version = db.prepare("SELECT v FROM meta WHERE k = 'version'").get()?.v || null;
    loadedLevel = db.prepare("SELECT v FROM meta WHERE k = 'level'").get()?.v || 'city'; // bases antigas eram cidade
  } catch (e) {
    console.error('[geo] não foi possível abrir a base de localização:', e.message);
    db = null; stmts = null; version = null; loadedLevel = null;
  }
}

function close() {
  try { if (db) db.close(); } catch { /* ignora */ }
  db = null; stmts = null;
}

// ---------- IPs ----------
function normalizeIp(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7); // IPv4 dentro de IPv6
  const zone = s.indexOf('%');
  if (zone > 0) s = s.slice(0, zone);
  return s;
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fe80:') || l.startsWith('fc') || l.startsWith('fd');
}

function ipv4ToInt(s) {
  const p = s.split('.');
  return ((+p[0] << 24) >>> 0) + (+p[1] << 16) + (+p[2] << 8) + +p[3];
}

function ipv6Top64(s) {
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
  const groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return BigInt('0x' + groups.slice(0, 4).map((g) => g.padStart(4, '0')).join('')) - OFFSET64;
}

/** IP mascarado para exibição: 189.45.x.x / 2804:14c:x:x */
function maskIp(raw) {
  const ip = normalizeIp(raw);
  if (net.isIP(ip) && isPrivate(ip)) return 'rede local'; // 127.0.0.1, ::1, 192.168.x.x… não identificam ninguém
  if (net.isIPv4(ip)) { const p = ip.split('.'); return `${p[0]}.${p[1]}.x.x`; }
  if (net.isIPv6(ip)) { const g = ip.split(':').filter(Boolean); return `${g[0] || '0'}:${g[1] || '0'}:x:x`; }
  return 'desconhecido';
}

/**
 * Local aproximado do IP. Retorna { kind: 'geo'|'local'|'unknown', label, city, region, cc, lat, lon }.
 * O IP em si não é guardado em lugar nenhum.
 */
function lookup(raw) {
  const ip = normalizeIp(raw);
  if (!net.isIP(ip)) return { kind: 'unknown', label: 'Local desconhecido' };
  if (isPrivate(ip)) return { kind: 'local', label: 'Rede local' };
  if (!stmts) return { kind: 'unknown', label: 'Local indisponível' };
  try {
    let hit;
    if (net.isIPv4(ip)) {
      const n = ipv4ToInt(ip);
      const r = stmts.v4.get(n);
      if (r && r.end >= n) hit = r.loc;
    } else {
      const n = ipv6Top64(ip);
      const r = stmts.v6.get(n);
      if (r && r.end >= n) hit = Number(r.loc);
    }
    if (!hit) return { kind: 'unknown', label: 'Local desconhecido' };
    const l = stmts.loc.get(hit);
    let country = l.cc;
    try { country = regionNames.of(l.cc) || l.cc; } catch { /* código inválido */ }
    const parts = [l.city, l.region && l.region !== l.city ? l.region : null, country].filter(Boolean);
    return { kind: 'geo', label: parts.join(', '), city: l.city, region: l.region, cc: l.cc, lat: l.lat, lon: l.lon };
  } catch (e) {
    console.error('[geo] falha na consulta:', e.message);
    return { kind: 'unknown', label: 'Local desconhecido' };
  }
}

// ---------- Atualização automática ----------
const monthOf = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

function wantedVersions() {
  const now = new Date();
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return [monthOf(now), monthOf(prev)];
}

function checkForUpdate() {
  if (updating || process.env.VANTIS_GEO === 'off') return;
  const [current, previous] = wantedVersions();
  // Já temos a base do mês E no nível desejado: nada a fazer. Se o nível mudou, reconstrói.
  if (version === current && loadedLevel === LEVEL) return;
  const versions = (version === previous && loadedLevel === LEVEL) ? [current] : [current, previous];
  updating = true;
  console.log(`[geo] buscando base de localização (${LEVEL}) ${versions.join(' ou ')} em segundo plano…`);
  const worker = new Worker(path.join(__dirname, 'geo-worker.js'), { workerData: { dataDir: DATA_DIR, versions, level: LEVEL } });
  worker.on('message', (m) => {
    if (m.type === 'log') console.log('[geo]', m.msg);
    if (m.type === 'error') console.log('[geo] atualização adiada:', m.msg);
    if (m.type === 'done') {
      close();
      try {
        fs.renameSync(m.file, GEO_FILE);
        console.log(`[geo] base ${m.version} pronta (${m.rows.toLocaleString('pt-BR')} faixas).`);
      } catch (e) { console.error('[geo] não foi possível trocar a base:', e.message); }
      open();
    }
  });
  worker.on('error', (e) => console.error('[geo] erro no atualizador:', e.message));
  worker.on('exit', () => { updating = false; });
}

function start() {
  if (!DatabaseSync) return; // ambiente sem sqlite (serverless): geolocalização desativada
  open();
  setTimeout(checkForUpdate, 5000).unref();
  setInterval(checkForUpdate, CHECK_EVERY_MS).unref();
}

const status = () => ({ ready: !!stmts, version });

module.exports = { start, lookup, maskIp, status };
