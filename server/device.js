'use strict';
// Descrição curta do dispositivo a partir do User-Agent: "Chrome no Windows", "Safari no iPhone".
// Não é identificação forte (o User-Agent pode ser alterado), serve apenas como pista visual.

function browserOf(ua) {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS/.test(ua)) return 'Firefox';
  if (/CriOS\/|Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'Safari';
  return 'Navegador desconhecido';
}

function osOf(ua) {
  if (/iPhone/.test(ua)) return { os: 'iPhone', type: 'celular' };
  if (/iPad/.test(ua)) return { os: 'iPad', type: 'tablet' };
  if (/Android/.test(ua)) return { os: 'Android', type: /Mobile/.test(ua) ? 'celular' : 'tablet' };
  if (/CrOS/.test(ua)) return { os: 'Chromebook', type: 'computador' };
  if (/Windows/.test(ua)) return { os: 'Windows', type: 'computador' };
  if (/Macintosh|Mac OS X/.test(ua)) return { os: 'macOS', type: 'computador' };
  if (/Linux/.test(ua)) return { os: 'Linux', type: 'computador' };
  return { os: 'sistema desconhecido', type: 'desconhecido' };
}

function describe(uaRaw) {
  const ua = String(uaRaw || '').slice(0, 400);
  if (!ua) return { label: 'Dispositivo desconhecido', type: 'desconhecido' };
  const { os, type } = osOf(ua);
  return { label: `${browserOf(ua)} no ${os}`, type };
}

module.exports = { describe };
