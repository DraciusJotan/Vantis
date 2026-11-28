'use strict';
// Thread separada que baixa o arquivo mensal gratuito da DB-IP (IP -> cidade) e monta um banco compacto.
// Roda fora da thread principal para o site não travar durante a importação.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const readline = require('node:readline');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { DatabaseSync } = require('node:sqlite');

const { dataDir, versions, level = 'country' } = workerData; // level: 'country' (leve) ou 'city'
const log = (msg) => parentPort.postMessage({ type: 'log', msg });

const OFFSET64 = 1n << 63n; // para guardar os 64 bits iniciais do IPv6 como inteiro com sinal, mantendo a ordem

function ipv4ToInt(s) {
  const p = s.split('.');
  return ((+p[0] << 24) >>> 0) + (+p[1] << 16) + (+p[2] << 8) + +p[3];
}

function ipv6Top64(s) {
  let [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
  const groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  const hex = groups.slice(0, 4).map((g) => g.padStart(4, '0')).join('');
  return BigInt('0x' + hex) - OFFSET64;
}

// Separa uma linha CSV respeitando campos entre aspas (cidades podem ter vírgula).
function splitCsv(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

async function download(version, dest) {
  const url = `https://download.db-ip.com/free/dbip-${level}-lite-${version}.csv.gz`;
  const res = await fetch(url, { headers: { 'User-Agent': 'VANTIS-geo-updater' } });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} em ${url}`), { status: res.status });
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
}

async function build(gzPath, outPath, version) {
  fs.rmSync(outPath, { force: true });
  const db = new DatabaseSync(outPath);
  db.exec(`
    PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA page_size = 4096;
    CREATE TABLE loc (id INTEGER PRIMARY KEY, cc TEXT, region TEXT, city TEXT, lat REAL, lon REAL);
    CREATE TABLE v4 (start INTEGER PRIMARY KEY, end INTEGER NOT NULL, loc INTEGER NOT NULL);
    CREATE TABLE v6 (start INTEGER PRIMARY KEY, end INTEGER NOT NULL, loc INTEGER NOT NULL);
    CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  const insLoc = db.prepare('INSERT INTO loc (id, cc, region, city, lat, lon) VALUES (?, ?, ?, ?, ?, ?)');
  const ins4 = db.prepare('INSERT OR IGNORE INTO v4 (start, end, loc) VALUES (?, ?, ?)');
  const ins6 = db.prepare('INSERT OR IGNORE INTO v6 (start, end, loc) VALUES (?, ?, ?)');
  const locIds = new Map();
  let pending4 = null; // faixa em construção (para unir vizinhas com o mesmo local)
  let pending6 = null;
  let rows = 0;

  const flush4 = () => { if (pending4) ins4.run(pending4[0], pending4[1], pending4[2]); pending4 = null; };
  const flush6 = () => { if (pending6) ins6.run(pending6[0], pending6[1], pending6[2]); pending6 = null; };

  db.exec('BEGIN');
  const rl = readline.createInterface({ input: fs.createReadStream(gzPath).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const f = splitCsv(line);
    let a, b, cc, region = '', city = '', lat = null, lon = null;
    if (f.length >= 8) {            // formato cidade: start,end,continente,país,região,cidade,lat,lon
      [a, b, , cc, region, city, lat, lon] = f;
      lat = Number(lat); lon = Number(lon);
    } else if (f.length === 3) {    // formato país: start,end,país
      [a, b, cc] = f;
    } else continue;
    if (!cc || cc === 'ZZ') continue; // faixas reservadas/sem local
    const key = `${cc}|${region}|${city}`;
    let id = locIds.get(key);
    if (id === undefined) {
      id = locIds.size + 1;
      locIds.set(key, id);
      insLoc.run(id, cc, region, city, lat, lon);
    }
    if (a.includes(':')) {
      const s = ipv6Top64(a);
      const e = ipv6Top64(b);
      if (pending6 && pending6[2] === id && s <= pending6[1] + 1n) { if (e > pending6[1]) pending6[1] = e; } else { flush6(); pending6 = [s, e, id]; }
    } else {
      const s = ipv4ToInt(a);
      const e = ipv4ToInt(b);
      if (pending4 && pending4[2] === id && s === pending4[1] + 1) pending4[1] = e; else { flush4(); pending4 = [s, e, id]; }
    }
    if (++rows % 500000 === 0) { db.exec('COMMIT; BEGIN'); log(`importadas ${rows.toLocaleString('pt-BR')} faixas…`); }
  }
  flush4(); flush6();
  db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('version', version);
  db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('level', level);
  db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('built_at', String(Date.now()));
  db.exec('COMMIT');
  db.exec('VACUUM');
  db.close();
  return rows;
}

(async () => {
  const gz = path.join(dataDir, 'geo-download.csv.gz');
  const out = path.join(dataDir, 'geo-new.db');
  try {
    let used = null;
    for (const v of versions) {
      try { await download(v, gz); used = v; break; } catch (e) { if (e.status !== 404) throw e; }
    }
    if (!used) throw new Error('Nenhuma versão do arquivo da DB-IP disponível.');
    log(`arquivo ${used} baixado; importando…`);
    const rows = await build(gz, out, used);
    parentPort.postMessage({ type: 'done', version: used, rows, file: out });
  } catch (e) {
    fs.rmSync(out, { force: true });
    parentPort.postMessage({ type: 'error', msg: e.message });
  } finally {
    fs.rmSync(gz, { force: true });
  }
})();
