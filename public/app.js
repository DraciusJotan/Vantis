'use strict';
// VANTIS — frontend. Todo texto vindo do servidor é inserido com textContent (nunca innerHTML),
// o que impede injeção de HTML/JS mesmo que um dado malicioso chegue ao banco.

(() => {
  const root = document.getElementById('app');
  const state = { user: null, courses: null, pendingCount: 0, notice: null };

  // O plano de fundo é fixo para todo o site, definido só em CSS (ver styles.css).

  // ---------- Utilidades ----------
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style') node.style.cssText = v; // via CSSOM: permitido pela CSP sem 'unsafe-inline'
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  const LOGO = () => el('img', { class: 'brand-mark', src: '/vantis.webp', alt: '', 'aria-hidden': 'true' });
  const brand = (href = '#/') => el('a', { class: 'brand', href }, LOGO(), 'VANTIS');

  async function api(path, { method = 'GET', body } = {}) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (method !== 'GET') {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-Vantis'] = '1';
      opts.body = JSON.stringify(body || {});
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch {
      throw new Error('Não foi possível falar com o servidor. Verifique sua conexão e tente novamente.');
    }
    let data = {};
    try { data = await res.json(); } catch { /* sem corpo */ }
    if (!res.ok) {
      const err = new Error(data.error || 'Algo deu errado. Tente novamente.');
      err.status = res.status;
      err.data = data;
      // Sessão expirou ou foi encerrada em outro lugar: volta ao login explicando o motivo.
      if (res.status === 401 && path !== '/api/login' && state.user) {
        state.user = null; state.courses = null;
        state.notice = 'Sua sessão expirou. Entre novamente para continuar.';
        render();
      }
      throw err;
    }
    return data;
  }

  // "agora", "há 5 min", "há 3 h", "há 2 dias"
  function relTime(ms) {
    const d = Date.now() - ms;
    if (d < 60000) return 'agora';
    const min = Math.round(d / 60000);
    if (min < 60) return `há ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `há ${h} h`;
    const days = Math.round(h / 24);
    return `há ${days} dia${days > 1 ? 's' : ''}`;
  }

  // Ícone simples por tipo de dispositivo (desenhado em SVG, sem imagens externas).
  function deviceIcon(type) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'dev-icon');
    svg.setAttribute('aria-hidden', 'true');
    const d = {
      celular: 'M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5Zm3 16h2',
      tablet: 'M5.5 3h13A1.5 1.5 0 0 1 20 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5v-15A1.5 1.5 0 0 1 5.5 3Zm5.5 15h2',
    }[type] || 'M3.5 5h17a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM8 20.5h8M12 17v3.5';
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.append(p);
    return svg;
  }

  function sessionStatus(s) {
    if (s.current) return el('span', { class: 'pill-s current', text: 'Esta sessão' });
    if (s.active) return el('span', { class: 'pill-s active', text: 'Ativa agora' });
    if (!s.lastSeen) return el('span', { class: 'pill-s idle', text: 'Estado desconhecido' });
    return el('span', { class: 'pill-s idle', text: `Inativa ${relTime(s.lastSeen)}` });
  }

  /** Lista de sessões. onRevoke(s) opcional: mostra o botão "Encerrar". */
  function sessionList(sessions, onRevoke) {
    if (!sessions.length) return el('div', { class: 'empty', text: 'Nenhuma sessão aberta.' });
    return el('ul', { class: 'sess-list' }, sessions.map((s) => el('li', { class: `sess${s.current ? ' is-current' : ''}` },
      deviceIcon(s.deviceType),
      el('div', { class: 'sess-main' },
        el('div', { class: 'sess-top' }, el('strong', { text: s.device }), sessionStatus(s)),
        el('div', { class: 'sess-meta' },
          el('span', { text: s.location + (s.locationKind === 'geo' ? ' (aproximado)' : '') }),
          el('span', { class: 'mono', text: `IP ${s.ip}` })),
        el('div', { class: 'sess-meta' },
          el('span', { text: `Entrou em ${s.createdAt ? fmtDate(s.createdAt) : 'desconhecido'}` }),
          el('span', { text: `Expira em ${s.expiresAt ? fmtDate(s.expiresAt) : 'desconhecido'}` }))),
      onRevoke && !s.current ? el('button', { class: 'btn ghost small', type: 'button', text: 'Encerrar', onclick: () => onRevoke(s) }) : null)));
  }

  function historyTable(history) {
    if (!history.length) return el('div', { class: 'empty', text: 'Nenhuma entrada registrada no período.' });
    return el('div', { class: 'table-wrap' }, el('table', { class: 'hist' },
      el('thead', {}, el('tr', {}, ['Quando', 'Dispositivo', 'Local aproximado', 'IP'].map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, history.map((h) => el('tr', {},
        el('td', { text: h.at ? fmtDate(h.at) : 'desconhecido' }),
        el('td', { text: h.device }),
        el('td', { text: h.location }),
        el('td', { class: 'mono', text: h.ip }))))));
  }

  const geoCredit = (g) => el('p', { class: 'geo-credit' },
    g.ready ? '' : 'A base de localização ainda está sendo preparada; novos acessos mostrarão o local em instantes. ',
    el('a', { href: g.credit.url, target: '_blank', rel: 'noopener noreferrer', text: g.credit.text }), '.');

  // Notificações discretas no canto da tela (substituem o alert() do navegador).
  function toast(text, kind = 'info') {
    let box = document.getElementById('toasts');
    if (!box) {
      box = el('div', { id: 'toasts', class: 'toasts', role: 'status', 'aria-live': 'polite' });
      document.body.append(box);
    }
    const t = el('div', { class: `toast ${kind}` }, el('span', { text }),
      el('button', { type: 'button', class: 'toast-x', 'aria-label': 'Fechar aviso', text: '×' }));
    const remove = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
    t.querySelector('.toast-x').addEventListener('click', remove);
    box.append(t);
    setTimeout(remove, kind === 'error' ? 7000 : 4000);
  }

  // O nome de usuário aparece SEMPRE; o apelido é só um complemento.
  const whoText = (username, nickname) => (nickname ? `${nickname} (@${username})` : `@${username}`);
  const firstName = (u) => u.nickname || u.username;

  const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

  function confirmDialog(title, text, okLabel = 'Confirmar') {
    const dlg = document.getElementById('confirm-dialog');
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-text').textContent = text;
    document.getElementById('confirm-ok').textContent = okLabel;
    dlg.returnValue = '';
    dlg.showModal();
    return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
  }

  function formMessage(form, kind, text) {
    let box = form.querySelector('.form-msg');
    if (!box) { box = el('div', { role: kind === 'error' ? 'alert' : 'status' }); form.append(box); }
    box.className = `form-msg ${kind}`;
    box.textContent = text;
  }

  function setBusy(form, busy) {
    form.querySelectorAll('button, input, textarea').forEach((x) => { x.disabled = busy; });
  }

  // ---------- Tela de entrada: só login; se o usuário for novo, vira "pedir acesso" ----------
  // Fundo: uma rede de pontos quase invisível que se desenha uma vez ao abrir.
  function networkBackdrop() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'net');
    svg.setAttribute('viewBox', '0 0 1200 800');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    svg.setAttribute('aria-hidden', 'true');
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const pts = Array.from({ length: 46 }, () => [rnd() * 1200, rnd() * 800]);
    const g = document.createElementNS(ns, 'g');
    pts.forEach(([x1, y1], i) => {
      pts.slice(i + 1).forEach(([x2, y2]) => {
        const d = Math.hypot(x2 - x1, y2 - y1);
        if (d > 190) return;
        const l = document.createElementNS(ns, 'line');
        Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => l.setAttribute(k, v.toFixed(1)));
        l.style.setProperty('--len', d.toFixed(0));
        l.style.animationDelay = `${(x1 / 1200) * 1.4}s`;
        g.append(l);
      });
    });
    pts.forEach(([cx, cy]) => {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', cx.toFixed(1)); c.setAttribute('cy', cy.toFixed(1)); c.setAttribute('r', '2.2');
      g.append(c);
    });
    svg.append(g);
    return svg;
  }

  function viewAuth() {
    const card = el('div', { class: 'gate-card' });

    const showLogin = (prefill = '') => {
      const form = el('form', { novalidate: true, autocomplete: 'on' },
        el('label', { for: 'u', text: 'Usuário' }),
        el('input', { id: 'u', name: 'username', autocomplete: 'username', required: true, maxlength: 32, autocapitalize: 'none', spellcheck: 'false', value: prefill }),
        el('label', { for: 'p', text: 'Senha' }),
        el('input', { id: 'p', name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 }),
        el('button', { class: 'btn block', type: 'submit', text: 'Entrar' }));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = form.username.value.trim();
        const password = form.password.value;
        if (!username || !password) return formMessage(form, 'error', 'Preencha usuário e senha.');
        setBusy(form, true);
        try {
          const data = await api('/api/login', { method: 'POST', body: { username, password } });
          if (data.newUser) return showRequest(username, password);
          state.user = data.user;
          render(); // mantém a página em que a pessoa estava (ex.: depois de a sessão expirar)
        } catch (err) {
          setBusy(form, false);
          form.password.value = '';
          formMessage(form, 'error', err.message);
        }
      });
      card.replaceChildren(form);
      if (state.notice) { formMessage(form, 'info', state.notice); state.notice = null; }
      requestAnimationFrame(() => (prefill ? form.password : form.username).focus());
    };

    const showRequest = (username, password) => {
      const form = el('form', { novalidate: true },
        el('h2', { text: 'Primeiro acesso' }),
        el('p', { class: 'sub' }, 'Ainda não existe a conta ', el('strong', { text: `@${username}` }),
          '. Confirme a senha para pedir acesso. Um administrador vai analisar o pedido.'),
        el('label', { for: 'p2', text: 'Confirme a senha' }),
        el('input', { id: 'p2', name: 'password2', type: 'password', autocomplete: 'new-password', required: true, maxlength: 128 }),
        el('div', { class: 'hint', text: 'Mínimo de 4 caracteres, com letras maiúsculas e minúsculas.' }),
        el('label', { for: 'rn', text: 'Como os administradores reconhecem você? (opcional)' }),
        el('textarea', { id: 'rn', name: 'note', maxlength: 200, rows: 2, placeholder: 'Indicação, turma, apelido conhecido…' }),
        el('button', { class: 'btn block', type: 'submit', text: 'Pedir acesso' }),
        el('button', { class: 'linklike', type: 'button', onclick: () => showLogin(username), text: 'Errei o usuário, voltar' }));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (form.password2.value !== password) return formMessage(form, 'error', 'As senhas não coincidem. Digite a mesma senha da tela anterior.');
        setBusy(form, true);
        try {
          await api('/api/register', { method: 'POST', body: { username, password, note: form.note.value } });
          const data = await api('/api/login', { method: 'POST', body: { username, password } });
          state.user = data.user;
          render();
        } catch (err) {
          setBusy(form, false);
          formMessage(form, 'error', err.message);
        }
      });
      card.replaceChildren(form);
      requestAnimationFrame(() => form.password2.focus());
    };

    showLogin();
    return el('main', { class: 'gate' },
      networkBackdrop(),
      el('div', { class: 'gate-inner' },
        el('div', { class: 'gate-brand' }, LOGO(), el('span', { text: 'VANTIS' })),
        el('p', { class: 'tagline', text: 'beyond the invisible network.' }),
        card));
  }


  function viewPending() {
    return el('main', {},
      el('div', { class: 'center-card' },
        el('div', { class: 'pulse', 'aria-hidden': 'true' }),
        el('h1', { text: 'Acesso em análise' }),
        el('p', { text: `Olá, ${whoText(state.user.username, state.user.nickname)}. Sua solicitação foi recebida e aguarda liberação de um administrador. Volte mais tarde.` }),
        el('div', { style: 'display:flex;gap:8px;justify-content:center' },
          el('button', { class: 'btn ghost', onclick: () => boot(), text: 'Verificar novamente' }),
          el('button', { class: 'btn ghost', onclick: logout, text: 'Sair' }),
        ),
      ));
  }

  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* ignora */ }
    state.user = null; state.courses = null; state.notice = 'Você saiu da sua conta.';
    location.hash = '#/';
    render();
  }

  // ---------- Estrutura autenticada ----------
  function topbar(active) {
    const link = (href, key, label, extra) => el('a', {
      href, class: active === key ? 'active' : '', 'aria-current': active === key ? 'page' : null,
    }, label, extra);
    const pending = state.pendingCount;
    const nav = el('nav', { class: 'topnav', 'aria-label': 'Principal' },
      link('#/', 'home', 'Estudos'),
      link('#/buscar', 'buscar', 'Buscar'),
      link('#/pratica', 'pratica', 'Prática'),
      state.user.role === 'admin'
        ? link('#/admin', 'admin', 'Painel', pending ? el('span', { class: 'badge', 'aria-label': `${pending} pedidos pendentes`, text: String(pending) }) : null)
        : null);
    return el('header', { class: 'topbar' }, brand(), nav, profileMenu());
  }

  function setPendingBadge(n) {
    state.pendingCount = n;
    const link = root.querySelector('.topnav a[href="#/admin"]');
    if (!link) return;
    const old = link.querySelector('.badge');
    if (old) old.remove();
    if (n) link.append(el('span', { class: 'badge', 'aria-label': `${n} pedidos pendentes`, text: String(n) }));
  }

  const initialOf = (u) => firstName(u).slice(0, 1).toUpperCase();

  // Avatar: mostra a foto do usuário quando existe; senão, a inicial. `cls` = 'lg' | 'xl' | 'xxl'.
  function avatarNode(u, cls = '') {
    const base = `avatar ${cls}`.trim();
    if (u && u.avatar) return el('span', { class: `${base} has-img`, 'aria-hidden': 'true' }, el('img', { class: 'avatar-img', src: u.avatar, alt: '' }));
    return el('span', { class: base, 'aria-hidden': 'true', text: initialOf(u) });
  }

  // Lê o arquivo de imagem, recorta no centro em quadrado e comprime — tudo no navegador.
  function fileToAvatarDataUrl(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('Escolha um arquivo de imagem.'));
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        if (!side) return reject(new Error('Imagem inválida.'));
        const S = 256;
        const canvas = document.createElement('canvas');
        canvas.width = S; canvas.height = S;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, S, S);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não foi possível ler a imagem.')); };
      img.src = url;
    });
  }

  // Menu da conta: abre no clique, navega com as setas, fecha com Esc, Tab ou clique fora.
  function profileMenu() {
    const u = state.user;
    const btn = el('button', { class: 'profile-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'profile-menu' },
      avatarNode(u),
      el('span', { class: 'profile-name', 'aria-hidden': 'true', text: firstName(u) }),
      el('span', { class: 'chev', 'aria-hidden': 'true' }),
      el('span', { class: 'sr-only', text: `Menu da conta de ${whoText(u.username, u.nickname)}` }));
    const items = [
      el('a', { role: 'menuitem', href: '#/perfil', text: 'Meu perfil' }),
      el('a', { role: 'menuitem', href: '#/salvos', text: 'Notas e favoritos' }),
      u.role === 'admin' ? el('a', { role: 'menuitem', href: '#/admin', text: 'Painel de acessos' }) : null,
      el('div', { class: 'menu-sep', role: 'separator' }),
      el('button', { role: 'menuitem', type: 'button', class: 'danger-item', onclick: () => logout(), text: 'Sair' }),
    ].filter(Boolean);
    const menu = el('div', { class: 'menu', id: 'profile-menu', role: 'menu', 'aria-label': 'Conta', hidden: true },
      el('div', { class: 'menu-head' },
        avatarNode(u, 'lg'),
        el('div', {},
          el('b', { text: firstName(u) }),
          el('small', { text: `@${u.username}` }),
          u.role === 'admin' ? el('span', { class: 'role-tag', text: 'Administrador' }) : null)),
      items);
    const focusables = () => [...menu.querySelectorAll('[role=menuitem]')];
    const onDoc = (e) => { if (!wrap.contains(e.target)) close(false); };
    const onKey = (e) => {
      const list = focusables();
      const i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'Tab') close(false);
      else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
    };
    function open(focusFirst) {
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      document.addEventListener('mousedown', onDoc);
      menu.addEventListener('keydown', onKey);
      if (focusFirst) focusables()[0].focus();
    }
    function close(returnFocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', onDoc);
      menu.removeEventListener('keydown', onKey);
      if (returnFocus) btn.focus();
    }
    btn.addEventListener('click', () => (menu.hidden ? open(false) : close(false)));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || ((e.key === 'Enter' || e.key === ' ') && menu.hidden)) { e.preventDefault(); open(true); }
    });
    menu.addEventListener('click', (e) => { if (e.target.closest('[role=menuitem]')) close(false); });
    const wrap = el('div', { class: 'profile' }, btn, menu);
    return wrap;
  }

  async function loadCourses(force) {
    if (!state.courses || force) state.courses = (await api('/api/courses')).courses;
    return state.courses;
  }

  function progressBar(pct, label) {
    const fill = el('i', { style: 'width:0%' });
    if (motionOK() && pct) requestAnimationFrame(() => { fill.style.transition = 'width 1s cubic-bezier(.22,.61,.36,1)'; fill.style.width = `${pct}%`; });
    else fill.style.width = `${pct}%`;
    return el('div', { class: 'bar', role: 'progressbar', 'aria-label': label, 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  }

  const motionOK = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Anima um número de 0 até o valor (ease-out). Sem movimento ou valor 0: mostra direto.
  function countUp(node, to, { suffix = '', dur = 1000, delay = 0 } = {}) {
    if (!motionOK() || !to) { node.textContent = `${to}${suffix}`; return; }
    node.textContent = `0${suffix}`;
    const run = (start) => {
      const step = (now) => {
        const t = Math.min(1, (now - start) / dur);
        node.textContent = `${Math.round(to * (1 - Math.pow(1 - t, 3)))}${suffix}`;
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    if (delay) setTimeout(() => requestAnimationFrame(run), delay); else requestAnimationFrame(run);
  }

  // Revela elementos uma vez, quando entram na tela (entrada única e discreta).
  const revealIO = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries, obs) => {
        for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); obs.unobserve(e.target); }
      }, { rootMargin: '0px 0px -8% 0px' })
    : null;
  function reveal(node, order = 0) {
    if (!revealIO || !motionOK()) return node;
    node.classList.add('reveal');
    if (order) node.style.setProperty('--d', `${Math.min(order, 6) * 70}ms`);
    requestAnimationFrame(() => revealIO.observe(node));
    return node;
  }

  // Anel de progresso "de missão": preenche ao aparecer.
  function progressRing(pct, label) {
    const ns = 'http://www.w3.org/2000/svg';
    const R = 52, C = 2 * Math.PI * R;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('class', 'ring');
    svg.setAttribute('role', 'progressbar');
    svg.setAttribute('aria-label', label);
    svg.setAttribute('aria-valuenow', String(pct));
    svg.setAttribute('aria-valuemin', '0');
    svg.setAttribute('aria-valuemax', '100');
    const mk = (cls) => { const c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', '60'); c.setAttribute('cy', '60'); c.setAttribute('r', String(R)); c.setAttribute('class', cls); return c; };
    const track = mk('ring-track');
    const fill = mk('ring-fill');
    fill.style.strokeDasharray = String(C);
    const target = C * (1 - pct / 100);
    fill.style.strokeDashoffset = motionOK() ? String(C) : String(target);
    const label1 = document.createElementNS(ns, 'text');
    label1.setAttribute('x', '60'); label1.setAttribute('y', '58'); label1.setAttribute('class', 'ring-pct'); label1.textContent = motionOK() && pct ? '0%' : `${pct}%`;
    const label2 = document.createElementNS(ns, 'text');
    label2.setAttribute('x', '60'); label2.setAttribute('y', '76'); label2.setAttribute('class', 'ring-sub'); label2.textContent = 'concluído';
    svg.append(track, fill, label1, label2);
    if (motionOK()) setTimeout(() => { fill.style.strokeDashoffset = String(target); countUp(label1, pct, { suffix: '%', dur: 1050 }); }, 250);
    return svg;
  }

  // Campo de "rede invisível" com uma varredura de radar que acende os nós ao passar.
  function heroField() {
    const canvas = el('canvas', { class: 'hero-field', 'aria-hidden': 'true' });
    const ctx = canvas.getContext('2d');
    let W = 0, H = 0, nodes = [], edges = [], raf = 0, sweep = 0, last = 0;
    let seed = 20260101;
    const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    function build() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = canvas.clientWidth; H = canvas.clientHeight;
      if (!W || !H) return;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed = 20260101;
      const n = Math.max(26, Math.min(64, Math.round((W * H) / 14000)));
      nodes = Array.from({ length: n }, () => ({ x: rnd() * W, y: rnd() * H }));
      edges = [];
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const dx = nodes[i].x - nodes[j].x, dy = nodes[i].y - nodes[j].y;
        const d = Math.hypot(dx, dy);
        if (d < 150) edges.push([i, j, d]);
      }
    }
    function frame(t) {
      if (!document.contains(canvas)) { cancelAnimationFrame(raf); return; }
      if (document.hidden) { raf = requestAnimationFrame(frame); return; }
      if (!W) build();
      const dt = last ? Math.min(t - last, 60) : 16; last = t;
      sweep = (sweep + dt * 0.00013) % 1.5; // 0..1 varre, 1..1.5 pausa
      draw(sweep <= 1 ? sweep * W : -999);
      raf = requestAnimationFrame(frame);
    }
    function draw(sx) {
      ctx.clearRect(0, 0, W, H);
      const band = 150;
      const glow = (x) => (sx < 0 ? 0 : Math.max(0, 1 - Math.abs(x - sx) / band));
      for (const [i, j, d] of edges) {
        const a = nodes[i], b = nodes[j];
        const g = Math.max(glow(a.x), glow(b.x));
        const base = (1 - d / 150) * 0.1;
        ctx.strokeStyle = `rgba(${g > 0.02 ? '232,64,74' : '120,100,98'}, ${base + g * 0.5})`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      for (const nd of nodes) {
        const g = glow(nd.x);
        ctx.beginPath(); ctx.arc(nd.x, nd.y, g > 0.3 ? 2.6 : 1.8, 0, 7);
        ctx.fillStyle = g > 0.1 ? `rgba(255,138,145,${0.5 + g * 0.5})` : 'rgba(120,100,98,0.5)';
        ctx.fill();
      }
      if (sx >= 0) {
        const grad = ctx.createLinearGradient(sx - band, 0, sx + band, 0);
        grad.addColorStop(0, 'rgba(232,64,74,0)');
        grad.addColorStop(0.5, 'rgba(232,64,74,0.10)');
        grad.addColorStop(1, 'rgba(232,64,74,0)');
        ctx.fillStyle = grad; ctx.fillRect(sx - band, 0, band * 2, H);
        ctx.strokeStyle = 'rgba(255,138,145,0.35)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); ctx.stroke();
      }
    }
    const onResize = () => { if (!document.contains(canvas)) { window.removeEventListener('resize', onResize); return; } W = 0; };
    window.addEventListener('resize', onResize);
    requestAnimationFrame(() => {
      build();
      if (motionOK()) { raf = requestAnimationFrame(frame); } else { draw(W * 0.62); }
    });
    return canvas;
  }

  async function viewHome() {
    const [courses, { announcements }, overview] = await Promise.all([loadCourses(true), api('/api/announcements'), api('/api/me/overview')]);
    const total = courses.reduce((n, c) => n + c.modules.length, 0);
    const doneAll = courses.reduce((n, c) => n + c.modules.filter((m) => m.done).length, 0);
    const pctAll = Math.round((doneAll / total) * 100);

    // Próximo passo: primeiro módulo não concluído, na ordem das formações.
    let next = null;
    for (const c of courses) {
      const m = c.modules.find((x) => !x.done);
      if (m) { next = { c, m }; break; }
    }
    let resumeKicker, resumeTitle, resumeMeta, resumeHref, resumeCta;
    if (next) {
      const label = /^\d+$/.test(next.m.number) ? `Módulo ${next.m.number}` : `Anexo ${next.m.number}`;
      resumeKicker = doneAll ? 'Continue de onde parou' : 'Sua missão começa aqui';
      resumeTitle = next.m.title;
      resumeMeta = `${label} · ${next.c.title}`;
      resumeHref = `#/c/${next.c.id}/${next.m.id}`;
      resumeCta = doneAll ? 'Continuar' : 'Começar';
    } else {
      resumeKicker = 'Todos os módulos concluídos';
      resumeTitle = 'Mantenha o olhar afiado';
      resumeMeta = 'Treine no simulador ou refaça as questões de qualquer módulo.';
      resumeHref = '#/pratica/simulador';
      resumeCta = 'Abrir o simulador';
    }

    // Hero: a "rede invisível" sob a missão do aluno.
    const hero = el('section', { class: 'hero' },
      heroField(),
      el('div', { class: 'hero-grad', 'aria-hidden': 'true' }),
      el('div', { class: 'hero-inner' },
        el('div', { class: 'hero-copy' },
          // O protagonista é o que estudar agora; o nome vira uma saudação discreta.
          el('p', { class: 'hero-hello', text: `Olá, ${firstName(state.user)}` }),
          el('p', { class: 'hero-kicker', text: resumeKicker }),
          el('h1', { class: 'hero-title', text: resumeTitle }),
          el('p', { class: 'hero-lead' },
            el('span', { class: 'hero-meta', text: resumeMeta })),
          el('a', { class: 'btn hero-cta', href: resumeHref, text: resumeCta })),
        el('div', { class: 'hero-ring' },
          progressRing(pctAll, 'Progresso geral'),
          el('p', { class: 'hero-ring-sub', text: `${doneAll} de ${total} módulos` }))));

    const page = el('main', { class: 'page home' }, hero);

    const goalPercent = overview.goal.target ? Math.min(100, Math.round((overview.goal.done / overview.goal.target) * 100)) : 0;
    page.append(el('section', { class: 'goal-strip' },
      el('div', {},
        el('div', { class: 'eyebrow', text: 'Ritmo de estudo · últimos 7 dias' }),
        el('strong', { text: overview.goal.target ? `${overview.goal.done} de ${overview.goal.target} módulos` : 'Meta pausada' }),
        el('p', { text: overview.goal.target ? 'Acompanhe seu ritmo sem perder o foco em aprender.' : 'Defina uma meta opcional quando quiser.' })),
      overview.goal.target ? progressBar(goalPercent, 'Progresso da meta semanal') : null,
      el('a', { class: 'btn ghost small', href: '#/perfil', text: overview.goal.target && goalPercent >= 100 ? 'Meta atingida · Ajustar' : 'Ajustar meta' })));

    if (announcements.length) {
      const a = announcements[0];
      page.append(el('aside', { class: 'notice', 'aria-label': 'Aviso dos administradores' },
        el('div', {},
          el('strong', { text: a.title }),
          el('p', { text: a.body }),
          el('small', { text: `${whoText(a.author, a.author_nickname)}, ${fmtDate(a.at)}` }))));
    }

    courses.forEach((c, ci) => {
      const done = c.modules.filter((m) => m.done).length;
      page.append(reveal(el('section', { class: 'course' },
        el('header', { class: 'course-head' },
          el('div', {},
            el('h2', { text: c.title }),
            el('p', { text: c.subtitle })),
          el('div', { class: 'progress' },
            el('span', { text: `${done}/${c.modules.length}` }),
            progressBar(Math.round((done / c.modules.length) * 100), `Progresso em ${c.title}`))),
        el('ol', { class: 'mod-list' },
          c.modules.map((m) => el('li', {},
            el('a', { class: `mod-row${m.done ? ' done' : ''}`, href: `#/c/${c.id}/${m.id}` },
              el('span', { class: 'num', text: m.number }),
              el('span', { class: 't', text: m.title }),
              m.hasQuiz && m.quizBest !== null ? el('span', { class: 'score', text: `${m.quizBest}%` }) : null,
              el('span', { class: 'state', 'aria-label': m.done ? 'concluído' : 'não concluído' })))))), ci + 1));
    });

    page.append(reveal(el('section', { class: 'tools' },
      el('h2', { text: 'Prática' }),
      el('div', { class: 'tool-row' },
        el('a', { href: '#/pratica/simulador' }, el('strong', { text: 'Simulador' }), el('span', { text: 'Ache os sinais em mensagens fictícias' })),
        el('a', { href: '#/pratica/revisao' }, el('strong', { text: 'Revisão espaçada' }), el('span', { text: 'Volte às questões que errou' })),
        el('a', { href: '#/pratica/flashcards' }, el('strong', { text: 'Flashcards' }), el('span', { text: 'Revise o glossário' })),
        el('a', { href: '#/salvos' }, el('strong', { text: 'Notas e favoritos' }), el('span', { text: 'Retome os módulos marcados' })),
        el('a', { href: '#/pratica/triagem' }, el('strong', { text: 'Ficha de triagem' }), el('span', { text: 'Use o modelo do Anexo A' })))), courses.length + 1));
    return [topbar('home'), page];
  }

  // ---------- Renderização dos blocos de conteúdo ----------
  function renderBlock(b) {
    switch (b.t) {
      case 'h': return el('h2', { text: b.text });
      case 'p': return el('p', { text: b.text });
      case 'list': return el('ul', {}, b.items.map((i) => el('li', { text: i })));
      case 'olist': return el('ol', {}, b.items.map((i) => el('li', { text: i })));
      case 'dl': return el('dl', {}, b.items.map(([k, v]) => el('div', {}, el('dt', { text: k }), el('dd', { text: v }))));
      case 'table': return el('div', { class: 'table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {}, b.head.map((x) => el('th', { scope: 'col', text: x })))),
        el('tbody', {}, b.rows.map((r) => el('tr', {}, r.map((x) => el('td', { text: x })))))));
      case 'callout': return el('div', { class: `callout ${b.kind || ''}` },
        el('b', { text: b.kind === 'warn' ? 'Atenção' : 'Nota' }), b.text);
      case 'code': return el('figure', { class: 'codeblock' },
        b.caption ? el('figcaption', { text: b.caption }) : null,
        el('pre', {}, el('code', { text: b.text })));
      case 'case': return el('article', { class: 'case' }, el('header', { text: b.title }), el('p', { text: b.text }));
      case 'exercises': return el('section', { class: 'exercise' },
        el('header', { text: 'Exercícios de fixação' }),
        el('ol', {}, b.items.map((i) => el('li', { text: i }))),
        b.answer ? el('details', {}, el('summary', { text: 'Ver gabarito comentado' }), el('p', { text: b.answer })) : null);
      case 'recs': return el('aside', { class: 'recs' },
        el('h4', { text: 'Recomendações profissionais' }), el('ul', {}, b.items.map((i) => el('li', { text: i }))));
      case 'steps': return el('ol', { class: 'steps' }, b.items.map(([t, d]) => el('li', {}, el('b', { text: t }), el('span', { text: d }))));
      default: return null;
    }
  }

  async function viewModule(courseId, moduleId) {
    const [courses, data, saved] = await Promise.all([
      loadCourses(),
      api(`/api/courses/${encodeURIComponent(courseId)}/modules/${encodeURIComponent(moduleId)}`),
      api(`/api/me/modules/${encodeURIComponent(courseId)}/${encodeURIComponent(moduleId)}`),
    ]);
    const course = courses.find((c) => c.id === courseId);
    const side = el('nav', { class: 'side', 'aria-label': 'Módulos' },
      el('a', { class: 'back', href: '#/', text: '← Todas as formações' }),
      el('h3', { text: course.title }),
      el('ol', {}, course.modules.map((m) => el('li', {},
        el('a', { href: `#/c/${course.id}/${m.id}`, class: [m.id === moduleId ? 'active' : '', m.done ? 'done' : ''].join(' ').trim(), 'aria-current': m.id === moduleId ? 'page' : null },
          el('span', { class: 'n', text: m.done ? '✓' : m.number }), el('span', { text: m.title }))))));

    const mod = data.module;
    let done = data.done;
    const toggle = el('button', { class: done ? 'btn ghost' : 'btn' });
    const toggleText = el('span');
    const paint = () => {
      toggle.textContent = done ? 'Desmarcar' : 'Marcar como concluído';
      toggle.className = done ? 'btn ghost small' : 'btn small';
      toggleText.textContent = done ? '✓ Módulo concluído.' : 'Terminou a leitura e os exercícios?';
    };
    paint();
    const bookmark = el('button', { class: 'btn ghost small', type: 'button' });
    const paintBookmark = () => {
      bookmark.textContent = saved.bookmarked ? '★ Favorito' : '☆ Favoritar módulo';
      bookmark.setAttribute('aria-pressed', String(saved.bookmarked));
    };
    paintBookmark();
    bookmark.addEventListener('click', async () => {
      bookmark.disabled = true;
      try {
        const result = await api(`/api/me/modules/${encodeURIComponent(courseId)}/${encodeURIComponent(moduleId)}`, {
          method: 'POST', body: { bookmarked: !saved.bookmarked, note: saved.note },
        });
        saved.bookmarked = result.bookmarked;
        saved.note = result.note;
        paintBookmark();
        toast(saved.bookmarked ? 'Módulo adicionado aos favoritos.' : 'Módulo removido dos favoritos.', 'success');
      } catch (err) { toast(err.message, 'error'); }
      bookmark.disabled = false;
    });
    const noteInput = el('textarea', { id: 'module-note', name: 'note', rows: 4, maxlength: 4000, 'aria-label': 'Anotação privada deste módulo', placeholder: 'Escreva uma nota para consultar depois...' });
    noteInput.value = saved.note;
    const noteForm = el('form', { class: 'module-note-form' },
      el('label', { for: 'module-note', text: 'Anotação privada' }),
      noteInput,
      el('div', { class: 'form-actions' }, el('button', { class: 'btn ghost small', type: 'submit', text: 'Salvar nota' })));
    noteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setBusy(noteForm, true);
      try {
        const result = await api(`/api/me/modules/${encodeURIComponent(courseId)}/${encodeURIComponent(moduleId)}`, {
          method: 'POST', body: { bookmarked: saved.bookmarked, note: noteInput.value },
        });
        saved.note = result.note;
        noteInput.value = result.note;
        toast('Anotação salva somente na sua conta.', 'success');
      } catch (err) { formMessage(noteForm, 'error', err.message); }
      setBusy(noteForm, false);
    });
    const moduleTools = el('section', { class: 'module-tools', 'aria-label': 'Ferramentas pessoais do módulo' },
      el('div', { class: 'module-tools-head' },
        el('div', {},
          el('h2', { text: 'Seu espaço de estudo' }),
          el('p', { text: 'Favoritos e anotações ficam privados na sua conta.' })),
        bookmark),
      noteForm);
    const setDone = (v) => {
      done = v;
      const m = course.modules.find((x) => x.id === moduleId);
      if (m) m.done = done;
      paint();
      const link = side.querySelector('a.active');
      if (link) { link.classList.toggle('done', done); link.querySelector('.n').textContent = done ? '✓' : mod.number; }
    };
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        await api('/api/progress', { method: 'POST', body: { courseId, moduleId, done: !done } });
        setDone(!done);
      } catch (err) { toast(err.message, 'error'); }
      toggle.disabled = false;
    });
    const quiz = data.hasQuiz ? await quizSection(courseId, moduleId, () => setDone(true)) : null;

    const article = el('article', { class: 'article' },
      el('div', { class: 'crumb', text: `${data.course.title}, ${/^\d+$/.test(mod.number) ? 'módulo ' + mod.number : 'anexo ' + mod.number}` }),
      el('h1', { text: mod.title }),
      mod.lead ? el('p', { class: 'lead', text: mod.lead }) : null,
      moduleTools,
      mod.blocks.map(renderBlock),
      quiz,
      el('footer', { class: 'module-foot' },
        el('div', { class: 'done-toggle' }, toggleText, toggle),
        el('nav', { class: 'pager', 'aria-label': 'Navegação entre módulos' },
          data.prev ? el('a', { href: `#/c/${courseId}/${data.prev.id}` }, el('small', { text: 'Anterior' }), data.prev.title) : null,
          data.next ? el('a', { class: 'next', href: `#/c/${courseId}/${data.next.id}` }, el('small', { text: 'Próximo' }), data.next.title) : null)));

    return [topbar('home'), el('div', { class: 'reader' }, side, el('main', {}, article))];
  }

  // ---------- Painel administrativo ----------
  // Classifica um evento do histórico para os filtros.
  function auditCategory(action) {
    const a = String(action || '');
    if (/aviso/i.test(a)) return 'avisos';
    // Ações de admin sobre outras contas ou de segurança = importantes.
    if (/\b(liberou|revogou|excluiu|bloqueada|criou o administrador|promoveu|removeu privilégio|redefiniu a senha de|encerrou (todas as sess|uma sess)ões? de|encerrou uma sessão de)/i.test(a)) return 'importantes';
    return 'usuarios'; // ações das próprias contas (solicitou, apelido, senha, sessões próprias)
  }

  function auditSection(events) {
    const enriched = events.map((ev) => ({ ...ev, cat: auditCategory(ev.action), text: [ev.actor, ev.action, ev.target].filter(Boolean).join(' ') }));
    const FILTERS = [
      ['todos', 'Todos'], ['importantes', 'Importantes'], ['usuarios', 'Usuários'], ['avisos', 'Avisos'],
    ];
    let active = 'todos';
    const count = (key) => (key === 'todos' ? enriched.length : enriched.filter((e) => e.cat === key).length);
    const body = el('div', {});
    const chips = el('div', { class: 'audit-filters', role: 'tablist', 'aria-label': 'Filtrar histórico' });

    const paint = () => {
      const rows = active === 'todos' ? enriched : enriched.filter((e) => e.cat === active);
      body.replaceChildren(rows.length
        ? el('ul', { class: 'feed' }, rows.map((ev) => el('li', { class: `feed-item ${ev.cat}` },
            el('span', { class: 'feed-dot', 'aria-hidden': 'true' }),
            el('span', { class: 'feed-text', text: ev.text }),
            el('time', { class: 'feed-time', text: relTime(ev.at), title: fmtDate(ev.at) }))))
        : el('div', { class: 'empty', text: 'Nenhum evento neste filtro.' }));
      chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.key === active)));
    };

    for (const [key, label] of FILTERS) {
      const n = count(key);
      const chip = el('button', { class: 'chip', type: 'button', role: 'tab', 'data-key': key, 'aria-selected': String(active === key),
        onclick: () => { active = key; paint(); } }, label, el('span', { class: 'chip-n', text: String(n) }));
      chip.dataset.key = key;
      chips.append(chip);
    }
    paint();

    return el('section', { class: 'section' },
      el('div', { class: 'section-head' },
        el('div', {}, el('h2', { text: 'Histórico de ações' }), el('p', { text: 'Últimos 100 eventos.' })),
        chips),
      body);
  }

  async function viewAdmin() {
    if (state.user.role !== 'admin') { location.hash = '#/'; return viewHome(); }
    const [{ users, totalModules }, { events }, { announcements }] = await Promise.all(
      [api('/api/admin/users'), api('/api/admin/audit'), api('/api/announcements')]);
    const pending = users.filter((u) => u.status === 'pending' && !u.banned);
    const approved = users.filter((u) => u.status === 'approved' && u.role !== 'admin' && !u.banned);
    const revoked = users.filter((u) => u.status === 'revoked' && !u.banned);
    const banned = users.filter((u) => u.banned && u.role !== 'admin');
    const admins = users.filter((u) => u.role === 'admin');
    state.pendingCount = pending.length;

    const act = async (u, action) => {
      const texts = {
        approve: ['Liberar acesso?', `"${u.username}" poderá entrar e ver todo o conteúdo de estudos.`, 'Liberar'],
        revoke: ['Revogar acesso?', `"${u.username}" será desconectado imediatamente e não poderá mais entrar.`, 'Revogar'],
        delete: ['Excluir conta?', `A conta "${u.username}" e o progresso dela serão apagados permanentemente. Isso não pode ser desfeito.`, 'Excluir'],
        reject: ['Recusar solicitação?', `A solicitação de "${u.username}" será apagada. A pessoa ainda poderá pedir acesso de novo.`, 'Recusar'],
        ban: ['Recusar e banir?', `"${u.username}" não poderá mais entrar, e novas solicitações feitas da mesma origem (IP de cadastro) serão recusadas — inclusive com outro nome de usuário. Redes compartilhadas ou troca de rede podem driblar isso.`, 'Banir'],
        unban: ['Remover banimento?', `"${u.username}" volta a poder solicitar acesso. A conta continua sem acesso até você liberar.`, 'Remover banimento'],
      };
      const [t, d, ok] = texts[action];
      if (action !== 'approve' && !(await confirmDialog(t, d, ok))) return;
      try {
        await api(`/api/admin/users/${u.id}/${action}`, { method: 'POST' });
        toast({
          approve: `Acesso de @${u.username} liberado.`, revoke: `Acesso de @${u.username} revogado.`,
          delete: `Conta @${u.username} excluída.`, reject: `Solicitação de @${u.username} recusada.`,
          ban: `@${u.username} foi banido.`, unban: `Banimento de @${u.username} removido.`,
        }[action], 'success');
        route();
      } catch (err) { toast(err.message, 'error'); }
    };

    const btn = (label, cls, fn) => el('button', { class: `btn small ${cls}`, onclick: fn, text: label });

    const userTable = (rows, cols, actions) => (rows.length
      ? el('div', { class: 'table-wrap' }, el('table', { class: 'users' },
        el('thead', {}, el('tr', {}, cols.map((c) => el('th', { text: c[0] })), actions ? el('th', {}, el('span', { class: 'sr-only', text: 'Ações' })) : null)),
        el('tbody', {}, rows.map((u) => el('tr', {},
          cols.map((c) => el('td', {}, c[1](u))),
          actions ? el('td', { class: 'actions' }, actions(u)) : null)))))
      : el('div', { class: 'empty', text: 'Nada por aqui.' }));

    const nameCell = (u) => [
      el('strong', { text: `@${u.username}` }),
      u.nickname ? el('span', { class: 'nick', text: ` · ${u.nickname}` }) : null,
      u.note ? el('span', { class: 'note', text: u.note }) : null];

    // Sinal de compartilhamento + resumo de acessos, com link para a atividade completa.
    const SIGNAL = { ok: ['Normal', 'ok'], attention: ['Atenção', 'attention'], alert: ['Possível compartilhamento', 'alert'] };
    const accessCell = (u) => {
      const [label, cls] = SIGNAL[u.signals.level];
      const n = u.signals.activeSessions;
      return [el('span', { class: `sig ${cls}`, text: label }),
        el('span', { class: 'note', text: `${n} ${n === 1 ? 'sessão aberta' : 'sessões abertas'} · último login ${u.last_login_at ? relTime(u.last_login_at) : 'desconhecido'}` })];
    };
    const activityBtn = (u) => el('a', { class: 'btn ghost small', href: `#/admin/u/${u.id}`, text: 'Atividade' });
    const alerts = users.filter((u) => u.signals.level === 'alert').length;
    const page = el('main', { class: 'page' },
      el('div', { class: 'page-head' },
        el('div', { class: 'eyebrow', text: 'Administração' }),
        el('h1', { text: 'Painel de acessos' }),
        el('p', { text: 'Libere, revogue ou exclua contas. Todas as ações ficam registradas no histórico.' })),
      el('div', { class: 'stats' },
        el('div', { class: `stat${pending.length ? ' hl' : ''}` }, el('b', { text: String(pending.length) }), el('span', { text: 'aguardando liberação' })),
        el('div', { class: 'stat' }, el('b', { text: String(approved.length) }), el('span', { text: 'alunos ativos' })),
        el('div', { class: `stat${alerts ? ' alert' : ''}` }, el('b', { text: String(alerts) }), el('span', { text: 'possíveis compartilhamentos' })),
        el('div', { class: 'stat' }, el('b', { text: String(revoked.length) }), el('span', { text: 'acessos revogados' }))),

      el('section', { class: 'section' },
        el('h2', { text: 'Solicitações pendentes' }),
        el('p', { text: 'Confirme por um canal que você já conhece que a pessoa realmente pediu acesso antes de liberar.' }),
        userTable(pending, [['Usuário', nameCell], ['Solicitado em', (u) => fmtDate(u.created_at)]],
          (u) => [btn('Liberar', '', () => act(u, 'approve')), btn('Recusar', 'ghost', () => act(u, 'reject')), btn('Recusar e banir', 'danger', () => act(u, 'ban'))])),

      el('section', { class: 'section' },
        el('h2', { text: 'Alunos com acesso' }),
        el('p', { text: 'Revogar encerra as sessões abertas na hora.' }),
        userTable(approved, [
          ['Usuário', nameCell],
          ['Liberado', (u) => `${fmtDate(u.approved_at)}${u.approved_by ? ' por ' + u.approved_by : ''}`],
          ['Acessos', accessCell],
          ['Módulos', (u) => `${u.modules_done}/${totalModules}`],
          ['Quizzes', (u) => (u.quizzes_done ? `${u.quizzes_done} · média ${u.quiz_avg}%` : '—')],
          ['Simulador', (u) => (u.sims_done ? `${u.sims_done} cenários` : '—')],
        ], (u) => [activityBtn(u), btn('Revogar', 'danger', () => act(u, 'revoke')), btn('Banir', 'danger', () => act(u, 'ban'))])),

      announcementsAdmin(announcements),

      el('section', { class: 'section' },
        el('h2', { text: 'Acessos revogados' }),
        userTable(revoked, [['Usuário', nameCell], ['Último login', (u) => fmtDate(u.last_login_at)]],
          (u) => [btn('Reativar', 'ghost', () => act(u, 'approve')), btn('Banir', 'danger', () => act(u, 'ban')), btn('Excluir', 'danger', () => act(u, 'delete'))])),

      el('section', { class: 'section' },
        el('h2', { text: 'Banidos' }),
        el('p', { text: 'Contas bloqueadas. Não entram e não conseguem pedir acesso de novo da mesma origem. Remover o banimento libera só o pedido — o acesso ainda depende de você.' }),
        userTable(banned, [['Usuário', nameCell], ['Último login', (u) => fmtDate(u.last_login_at)]],
          (u) => [btn('Remover banimento', 'ghost', () => act(u, 'unban')), btn('Excluir', 'danger', () => act(u, 'delete'))])),

      el('section', { class: 'section' },
        el('h2', { text: 'Administradores' }),
        el('p', { text: 'Por segurança, administradores só são criados ou removidos pela linha de comando do servidor.' }),
        userTable(admins, [['Usuário', nameCell], ['Acessos', accessCell]], (u) => [activityBtn(u)])),

      el('section', { class: 'section' },
        el('h2', { text: 'Limitador de tentativas' }),
        el('p', { text: 'Se alguém vir "Muitas solicitações" ao tentar entrar ou pedir acesso, zere os contadores para liberar na hora. Útil em testes.' }),
        el('div', { class: 'form-actions' },
          btn('Zerar limitador', 'ghost', async (e) => {
            const b = e.currentTarget;
            if (!(await confirmDialog('Zerar o limitador de tentativas?',
              'Os contadores de login, pedido de acesso e requisições serão zerados para todos. Use quando alguém estiver travado por "Muitas solicitações".', 'Zerar'))) return;
            b.disabled = true;
            try {
              await api('/api/admin/rate-limits/clear', { method: 'POST' });
              toast('Limitador zerado. Já é possível tentar de novo.', 'success');
              route();
            } catch (err) { b.disabled = false; toast(err.message, 'error'); }
          }))),

      auditSection(events),
    );
    return [topbar('admin'), page];
  }

  // ---------- Perfil ----------
  async function viewProfile() {
    const u = state.user;
    const [ov, sess] = await Promise.all([api('/api/me/overview'), api('/api/me/sessions')]);
    const revokeOwn = async (s) => {
      if (!(await confirmDialog('Encerrar esta sessão?', `${s.device}, ${s.location}. Quem estiver usando essa sessão vai precisar entrar de novo.`, 'Encerrar'))) return;
      try { await api(`/api/me/sessions/${s.id}/revoke`, { method: 'POST' }); toast('Sessão encerrada.', 'success'); route(); } catch (err) { toast(err.message, 'error'); }
    };
    const avg = (x) => (x === null || x === undefined ? 'sem nota ainda' : `média ${x}%`);
    const dateOnly = (ms) => (ms ? new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }) : '—');

    // Apelido
    const nickForm = el('form', { class: 'stack', novalidate: true },
      el('label', { for: 'nk', text: 'Apelido' }),
      el('input', { id: 'nk', name: 'nickname', maxlength: 32, value: u.nickname || '', autocomplete: 'nickname', placeholder: 'Ex.: Jota' }),
      el('div', { class: 'hint', text: `Aparece junto do seu usuário, como "${u.nickname || 'Jota'} (@${u.username})". Deixe em branco para remover.` }),
      el('div', { class: 'form-actions' }, el('button', { class: 'btn', type: 'submit', text: 'Salvar apelido' })));
    nickForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setBusy(nickForm, true);
      try {
        const { nickname } = await api('/api/me/nickname', { method: 'POST', body: { nickname: nickForm.elements.nickname.value } });
        state.user.nickname = nickname;
        toast(nickname ? 'Apelido salvo.' : 'Apelido removido.', 'success');
        route();
      } catch (err) { setBusy(nickForm, false); formMessage(nickForm, 'error', err.message); }
    });

    // Senha
    const pwForm = el('form', { class: 'stack', novalidate: true },
      el('input', { type: 'text', name: 'username', autocomplete: 'username', value: u.username, hidden: true, readonly: true }),
      el('label', { for: 'cp', text: 'Senha atual' }),
      el('input', { id: 'cp', name: 'current', type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 }),
      el('label', { for: 'np', text: 'Nova senha' }),
      el('input', { id: 'np', name: 'next', type: 'password', autocomplete: 'new-password', required: true, minlength: 4, maxlength: 128 }),
      el('div', { class: 'hint', text: 'Mínimo de 4 caracteres, com letras maiúsculas e minúsculas.' }),
      el('label', { for: 'np2', text: 'Confirme a nova senha' }),
      el('input', { id: 'np2', name: 'next2', type: 'password', autocomplete: 'new-password', required: true, maxlength: 128 }),
      el('div', { class: 'form-actions' }, el('button', { class: 'btn', type: 'submit', text: 'Alterar senha' })));
    pwForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = pwForm.elements;
      if (!f.current.value || !f.next.value) return formMessage(pwForm, 'error', 'Preencha a senha atual e a nova senha.');
      if (f.next.value !== f.next2.value) return formMessage(pwForm, 'error', 'As senhas novas não coincidem.');
      setBusy(pwForm, true);
      try {
        await api('/api/me/password', { method: 'POST', body: { current: f.current.value, next: f.next.value } });
        pwForm.reset();
        toast('Senha alterada. As outras sessões foram encerradas.', 'success');
        route();
      } catch (err) { setBusy(pwForm, false); formMessage(pwForm, 'error', err.message); }
    });

    const logoutAll = el('button', { class: 'btn danger', type: 'button', text: 'Sair de todos os dispositivos' });
    logoutAll.addEventListener('click', async () => {
      const ok = await confirmDialog('Sair de todos os dispositivos?',
        'Todas as sessões desta conta serão encerradas, inclusive esta. Você vai precisar entrar de novo.', 'Sair de todos');
      if (!ok) return;
      try {
        await api('/api/me/logout-all', { method: 'POST' });
        state.user = null; state.courses = null; state.notice = 'Você saiu de todos os dispositivos.';
        location.hash = '#/';
        render();
      } catch (err) { toast(err.message, 'error'); }
    });

    const card = (title, desc, body) => el('section', { class: 'set-card' },
      el('div', { class: 'set-desc' }, el('h2', { text: title }), el('p', { text: desc })),
      el('div', { class: 'set-body' }, body));
    const goalForm = el('form', { class: 'stack', novalidate: true },
      el('label', { for: 'weekly-goal', text: 'Módulos por período de 7 dias' }),
      el('input', { id: 'weekly-goal', name: 'target', type: 'number', min: 0, max: 20, step: 1, required: true }),
      el('p', { class: 'hint', text: `Use 0 para pausar. Concluídos nos últimos 7 dias: ${ov.goal.done}.` }),
      el('div', { class: 'form-actions' }, el('button', { class: 'btn', type: 'submit', text: 'Salvar meta' })));
    goalForm.querySelector('input').value = String(ov.goal.target);
    goalForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawTarget = goalForm.querySelector('input').value.trim();
      const target = Number(rawTarget);
      if (!rawTarget || !Number.isInteger(target) || target < 0 || target > 20) {
        formMessage(goalForm, 'error', 'Informe um número inteiro entre 0 e 20.');
        return;
      }
      setBusy(goalForm, true);
      try {
        await api('/api/me/goal', { method: 'POST', body: { target } });
        toast(target ? 'Meta semanal salva.' : 'Meta pausada.', 'success');
        route();
      } catch (err) {
        setBusy(goalForm, false);
        formMessage(goalForm, 'error', err.message);
      }
    });

    // Foto de perfil: escolher/trocar/remover (recorte e compressão no navegador)
    const fileInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr-only' });
    const chooseBtn = el('button', { class: 'btn', type: 'button', text: u.avatar ? 'Trocar foto' : 'Escolher foto' });
    const removeBtn = el('button', { class: 'btn ghost', type: 'button', text: 'Remover' });
    const setPhotoBusy = (on) => { chooseBtn.disabled = on; removeBtn.disabled = on; };
    chooseBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      setPhotoBusy(true);
      try {
        const dataUrl = await fileToAvatarDataUrl(file);
        const { avatar } = await api('/api/me/avatar', { method: 'POST', body: { avatar: dataUrl } });
        state.user.avatar = avatar;
        toast('Foto de perfil atualizada.', 'success');
        route();
      } catch (err) { setPhotoBusy(false); toast(err.message, 'error'); }
    });
    removeBtn.addEventListener('click', async () => {
      if (!(await confirmDialog('Remover a foto de perfil?', 'Sua conta volta a mostrar a inicial do nome.', 'Remover'))) return;
      setPhotoBusy(true);
      try {
        await api('/api/me/avatar/remove', { method: 'POST' });
        state.user.avatar = null;
        toast('Foto removida.', 'success');
        route();
      } catch (err) { setPhotoBusy(false); toast(err.message, 'error'); }
    });
    const photoBody = el('div', { class: 'photo-edit' },
      avatarNode(u, 'xl'),
      el('div', {},
        el('div', { class: 'form-actions' }, chooseBtn, u.avatar ? removeBtn : null),
        el('p', { class: 'hint', text: 'PNG, JPG ou WebP. A imagem é recortada em quadrado automaticamente.' })),
      fileInput);

    // Números com contagem animada (denominador discreto)
    const statCard = (done, total, label) => el('div', { class: 'stat' },
      el('b', {}, el('span', { class: 'js-count', 'data-to': String(done), text: '0' }), el('span', { class: 'stat-of', text: `/${total}` })),
      el('span', { text: label }));
    const statSection = el('div', { class: 'stats' },
      statCard(ov.modules.done, ov.modules.total, 'módulos concluídos'),
      statCard(ov.quizzes.done, ov.quizzes.total, `questionários · ${avg(ov.quizzes.avg)}`),
      statCard(ov.simulator.done, ov.simulator.total, `cenários · ${avg(ov.simulator.avg)}`));
    requestAnimationFrame(() => statSection.querySelectorAll('.js-count')
      .forEach((n) => countUp(n, Number(n.dataset.to), { dur: 900, delay: 250 })));

    return [topbar(''), el('main', { class: 'page profile-page' },
      el('header', { class: 'profile-hero' },
        el('div', { class: 'profile-cover', 'aria-hidden': 'true' }),
        el('div', { class: 'profile-id' },
          avatarNode(u, 'xxl'),
          el('div', { class: 'profile-id-text' },
            el('h1', { text: firstName(u) }),
            el('p', { class: 'profile-sub' },
              el('span', { class: 'mono', text: `@${u.username}` }),
              u.role === 'admin' ? el('span', { class: 'role-tag', text: 'Administrador' }) : null,
              el('span', { text: `Membro desde ${dateOnly(ov.memberSince)}` }))))),
      reveal(statSection, 1),
      reveal(el('section', { class: 'prof-group' },
        el('div', { class: 'section-head' }, el('div', {}, el('h2', { text: 'Conta' }), el('p', { text: 'Como você aparece e a sua meta de estudo.' }))),
        card('Foto de perfil', 'Escolha uma imagem para a sua conta. Ela aparece no seu perfil e no menu do topo.', photoBody),
        card('Identificação', 'O nome de usuário é permanente e fica sempre visível. O apelido é opcional e pode mudar quando quiser.',
          [el('div', { class: 'identity' }, el('small', { text: 'Nome de usuário' }), el('b', { class: 'mono', text: `@${u.username}` })), nickForm]),
        card('Meta de estudo', 'Escolha quantos módulos gostaria de concluir em cada período móvel de sete dias. A meta é opcional.', goalForm)), 2),
      reveal(el('section', { class: 'prof-group' },
        el('div', { class: 'section-head' }, el('div', {}, el('h2', { text: 'Segurança' }), el('p', { text: 'Sua senha e os dispositivos conectados agora à sua conta.' }))),
        card('Senha', 'Use uma senha que você não usa em nenhum outro site. Ao trocar, as outras sessões abertas são encerradas.', pwForm),
        card('Sessões', 'Onde sua conta está conectada agora. Se aparecer algo que você não reconhece, encerre a sessão e troque a senha.',
          [sessionList(sess.sessions, revokeOwn),
            el('div', { class: 'form-actions' }, logoutAll),
            el('h3', { class: 'sub-h', text: 'Entradas recentes' }),
            historyTable(sess.history),
            geoCredit(sess.geo)])), 3))];
  }

  // ---------- Questões ----------
  function questionForm(questions, submitLabel, onSubmit) {
    const form = el('form', { class: 'quiz', novalidate: true });
    questions.forEach((qq, i) => {
      form.append(el('fieldset', { class: 'q', 'data-i': String(i) },
        el('legend', {}, el('span', { class: 'qn', text: String(i + 1).padStart(2, '0') }), qq.q),
        qq.options.map((o, j) => el('label', { class: 'opt' },
          el('input', { type: 'radio', name: `q${i}`, value: String(j) }), el('span', { text: o })))));
    });
    const btn = el('button', { class: 'btn', type: 'submit', text: submitLabel });
    const msg = el('div', { class: 'quiz-msg', role: 'status' });
    form.append(el('div', { class: 'quiz-actions' }, btn, msg));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const answers = questions.map((_, i) => {
        const c = form.querySelector(`input[name=q${i}]:checked`);
        return c ? Number(c.value) : -1;
      });
      if (answers.includes(-1)) { msg.className = 'quiz-msg error'; msg.textContent = 'Responda todas as perguntas.'; return; }
      btn.disabled = true;
      try { await onSubmit(answers, form, msg, btn); } catch (err) { msg.className = 'quiz-msg error'; msg.textContent = err.message; btn.disabled = false; }
    });
    return form;
  }

  function markResults(form, results, reveal) {
    form.querySelectorAll('input').forEach((i) => { i.disabled = true; });
    results.forEach((r, i) => {
      const fs = form.querySelector(`fieldset[data-i="${i}"]`);
      fs.classList.add(r.correct ? 'right' : 'wrong');
      const labels = fs.querySelectorAll('.opt');
      if (r.chosen >= 0 && labels[r.chosen]) labels[r.chosen].classList.add(r.correct ? 'is-right' : 'is-wrong');
      if (reveal && Number.isInteger(r.answer) && labels[r.answer]) labels[r.answer].classList.add('is-right');
      if (reveal && r.explain) fs.append(el('p', { class: 'explain', text: r.explain }));
    });
  }

  async function quizSection(courseId, moduleId, onPass) {
    const data = await api(`/api/quiz/${encodeURIComponent(courseId)}/${encodeURIComponent(moduleId)}`);
    if (!data.questions) return null;
    const wrap = el('section', { class: 'quiz-wrap', id: 'quiz' });
    let best = data.best;
    const header = () => el('header', {},
      el('div', { class: 'eyebrow', text: 'Quiz do módulo' }),
      el('h2', { text: 'Teste o que você aprendeu' }),
      el('p', { text: `${data.questions.length} perguntas · acerte ${data.passMark}% ou mais para concluir o módulo automaticamente.${best !== null ? ` Sua melhor nota: ${best}%.` : ''}` }));
    const start = () => {
      const form = questionForm(data.questions, 'Corrigir quiz', async (answers, f, msg, btn) => {
        const r = await api(`/api/quiz/${encodeURIComponent(courseId)}/${encodeURIComponent(moduleId)}`, { method: 'POST', body: { answers } });
        markResults(f, r.results, true);
        best = best === null ? r.score : Math.max(best, r.score);
        msg.className = `quiz-result ${r.passed ? 'pass' : 'fail'}`;
        msg.replaceChildren(
          el('span', { class: 'quiz-score', text: `${r.score}%` }),
          el('div', { class: 'quiz-result-body' },
            el('span', { class: `vbadge ${r.passed ? 'ok' : 'warn'}`, text: r.passed ? 'Aprovado' : 'Quase lá' }),
            el('p', { text: r.passed
              ? `${r.right} de ${r.total} certas — módulo concluído.`
              : `${r.right} de ${r.total} certas. Revise as explicações e tente de novo (mínimo ${r.passMark}%).` })));
        btn.replaceWith(el('button', { class: 'btn ghost', type: 'button', onclick: start, text: 'Refazer quiz' }));
        if (r.passed) onPass();
      });
      wrap.replaceChildren(header(), form);
    };
    start();
    return wrap;
  }

  // ---------- Prática: hub ----------
  async function viewPractice() {
    // Métricas reais, para cada atalho dizer o que te espera. Se algo falhar, o cartão aparece sem número.
    let sim = null, dueCount = null;
    const [ov, rev] = await Promise.allSettled([api('/api/me/overview'), api('/api/me/review')]);
    if (ov.status === 'fulfilled') sim = ov.value.simulator;
    if (rev.status === 'fulfilled') dueCount = rev.value.dueCount;

    const card = (href, { title, text, metric, cta, flag }) => el('a', { class: 'pcard', href },
      flag ? el('span', { class: 'pcard-flag', text: flag }) : null,
      el('h3', { text: title }),
      el('p', { text }),
      el('div', { class: 'pcard-foot' },
        el('span', { class: 'pcard-metric', text: metric || '' }),
        el('span', { class: 'pcard-cta', text: cta })));

    const group = (title, desc, cards) => el('section', { class: 'pgroup' },
      el('div', { class: 'pgroup-head' }, el('h2', { text: title }), el('p', { text: desc })),
      el('div', { class: 'pgrid' }, cards.map((c, i) => reveal(c, i + 1))));

    return [topbar('pratica'), el('main', { class: 'page practice-page' },
      el('div', { class: 'page-head' },
        el('h1', { text: 'Treine na prática' }),
        el('p', { text: 'Tudo aqui é fictício e roda no seu navegador — nada é feito contra sistemas reais. Comece pelos exercícios e use a revisão para fixar.' })),

      group('Exercícios', 'Mão na massa, com casos fictícios.', [
        card('#/pratica/simulacao-web', { flag: 'Comece por aqui', title: 'Simulação web no navegador',
          text: 'Acompanhe uma simulação de disponibilidade ao vivo e compare falhas fictícias — sem tocar em nenhum servidor real.', cta: 'Praticar' }),
        card('#/pratica/simulador', { title: 'Ache os sinais',
          text: 'E-mails, SMS e ligações fingindo ser confiáveis. Marque o que está suspeito e escolha a conduta certa.',
          metric: sim ? `${sim.done} de ${sim.total} cenários` : null, cta: 'Praticar' }),
      ]),

      group('Revisão', 'Fixe o que você já estudou.', [
        card('#/pratica/revisao', { title: 'Questões para revisar',
          text: 'As perguntas que você errou voltam em intervalos até você acertar com segurança.',
          metric: dueCount != null ? (dueCount ? `${dueCount} para hoje` : 'Em dia, nada para hoje') : null, cta: 'Revisar' }),
        card('#/pratica/flashcards', { title: 'Flashcards do glossário',
          text: 'Vire o cartão e teste se você lembra o termo antes de ver a resposta.', cta: 'Abrir' }),
      ]),

      group('Seu material', 'O que é seu fica guardado aqui.', [
        card('#/salvos', { title: 'Notas e favoritos',
          text: 'Os módulos que você marcou e as anotações privadas da sua conta.', cta: 'Abrir' }),
        card('#/pratica/triagem', { title: 'Ficha de triagem',
          text: 'Preencha o modelo de triagem (Anexo A.1) para um caso fictício e baixe ou imprima.', cta: 'Abrir' }),
      ]))];
  }

  // ---------- Busca e materiais salvos ----------
  async function viewSearch() {
    const input = el('input', { id: 'study-search', type: 'search', maxlength: 100, placeholder: 'Ex.: autorização em APIs', autocomplete: 'off' });
    input.value = state.searchQuery || '';
    const status = el('p', { class: 'search-status', role: 'status', 'aria-live': 'polite', text: 'Pesquise nos módulos, exercícios e glossários.' });
    const results = el('div', { class: 'search-results' });
    const form = el('form', { class: 'search-form' },
      el('label', { for: 'study-search', text: 'O que você quer estudar?' }),
      input,
      el('button', { class: 'btn', type: 'submit', text: 'Buscar' }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const query = input.value.trim();
      state.searchQuery = query;
      if (query.length < 2) {
        status.textContent = 'Digite pelo menos dois caracteres.';
        results.replaceChildren();
        return;
      }
      const button = form.querySelector('button');
      button.disabled = true;
      status.textContent = 'Buscando no conteúdo...';
      try {
        const { results: found } = await api(`/api/study/search?q=${encodeURIComponent(query)}`);
        status.textContent = found.length ? `${found.length} módulo(s) encontrado(s).` : 'Nenhum módulo encontrado. Tente outros termos.';
        results.replaceChildren(...found.map((item) => el('a', { class: 'search-result', href: `#/c/${item.courseId}/${item.moduleId}` },
          el('span', { class: 'eyebrow', text: `${item.courseTitle} · ${/^\d+$/.test(item.number) ? 'Módulo ' + item.number : 'Anexo ' + item.number}` }),
          el('strong', { text: item.title }),
          el('p', { text: item.snippet }))));
      } catch (err) {
        status.textContent = err.message;
        results.replaceChildren();
      }
      button.disabled = false;
    });
    return [topbar('buscar'), el('main', { class: 'page search-page' },
      el('div', { class: 'page-head' },
        el('div', { class: 'eyebrow', text: 'Biblioteca de estudos' }),
        el('h1', { text: 'Buscar conteúdo' }),
        el('p', { text: 'Encontre temas nos módulos publicados, exemplos, exercícios e glossários.' })),
      form, status, results)];
  }

  async function viewSaved() {
    const { saved } = await api('/api/me/saved');
    const items = saved.map((item) => el('article', { class: 'saved-item' },
      el('div', { class: 'saved-item-head' },
        el('div', {},
          el('span', { class: 'eyebrow', text: `${item.courseTitle} · ${/^\d+$/.test(item.number) ? 'Módulo ' + item.number : 'Anexo ' + item.number}` }),
          el('h2', { text: item.moduleTitle })),
        item.bookmarked ? el('span', { class: 'saved-star', 'aria-label': 'Favorito', text: '★' }) : null),
      item.note ? el('p', { class: 'saved-note', text: item.note }) : el('p', { class: 'muted', text: 'Favorito sem anotação.' }),
      el('a', { class: 'btn ghost small', href: `#/c/${item.courseId}/${item.moduleId}`, text: 'Abrir módulo' })));
    return [topbar(''), el('main', { class: 'page saved-page' },
      el('div', { class: 'page-head' },
        el('div', { class: 'eyebrow', text: 'Materiais pessoais' }),
        el('h1', { text: 'Notas e favoritos' }),
        el('p', { text: 'Suas anotações ficam privadas e só aparecem na sua conta.' })),
      saved.length ? el('div', { class: 'saved-list' }, items) : el('div', { class: 'empty' },
        'Você ainda não salvou nenhum módulo. Abra uma aula para favoritar ou escrever uma nota.'))];
  }

  // ---------- Revisão espaçada ----------
  async function viewReview() {
    const { items } = await api('/api/me/review');
    let position = 0;
    const content = el('section', { class: 'review-content', 'aria-live': 'polite' });
    const page = el('main', { class: 'page review-page' },
      el('div', { class: 'page-head' },
        el('a', { class: 'back', href: '#/pratica', text: '← Prática' }),
        el('div', { class: 'eyebrow', text: 'Revisão espaçada' }),
        el('h1', { text: 'Retome as questões erradas' }),
        el('p', { text: 'As perguntas respondidas incorretamente voltam à fila depois de um intervalo.' })),
      content);

    const showNext = () => {
      if (position >= items.length) {
        content.replaceChildren(
          el('div', { class: 'empty' }, items.length
            ? 'Revisão concluída por hoje. As perguntas voltam conforme o intervalo de cada uma.'
            : 'Nenhuma pergunta para revisar agora. As respostas erradas entram na fila para uma próxima sessão.'),
          el('div', { class: 'form-actions' },
            el('a', { class: 'btn', href: '#/pratica', text: 'Voltar à prática' }),
            el('a', { class: 'btn ghost', href: '#/buscar', text: 'Buscar um assunto' })));
        return;
      }
      const item = items[position];
      const details = item.flashcards.length ? el('details', { class: 'review-cards' },
        el('summary', { text: 'Revisar conceitos relacionados' }),
        item.flashcards.map((card) => el('div', {},
          el('strong', { text: card.term }),
          el('p', { text: card.def })))) : null;
      const form = questionForm([{ q: item.question, options: item.options }], 'Conferir resposta', async (answers, f, msg, btn) => {
        const result = await api('/api/me/review', { method: 'POST', body: {
          courseId: item.courseId, moduleId: item.moduleId, questionIndex: item.questionIndex, answer: answers[0],
        } });
        markResults(f, [{ chosen: answers[0], correct: result.correct, answer: result.answer, explain: result.explain }], true);
        msg.className = `quiz-msg ${result.correct ? 'success' : 'error'}`;
        msg.textContent = result.correct ? 'Correto. Esta questão foi reagendada para revisão.' : 'Ainda não. Reveja a explicação; a questão voltará à fila.';
        btn.replaceWith(el('button', { class: 'btn ghost', type: 'button', onclick: () => { position++; showNext(); }, text: position + 1 < items.length ? 'Próxima questão' : 'Concluir revisão' }));
      });
      if (details) form.append(details);
      content.replaceChildren(
        el('div', { class: 'review-progress' },
          el('span', { class: 'eyebrow', text: `${item.courseTitle} · ${item.moduleTitle}` }),
          el('span', { class: 'review-counter', text: `${position + 1} de ${items.length}` })),
        form);
    };
    showNext();
    return [topbar('pratica'), page];
  }

  // ---------- Simulação web segura, executada somente no navegador ----------
  async function viewWebSimulation() {
    const data = await api('/api/labs');
    const lab = data.labs.find((item) => item.id === 'browser-web');
    if (!lab) throw new Error('A simulação web não está disponível.');

    const counter = el('span', { class: 'lab-count', text: `${data.doneCount}/${data.total} exercícios` });
    const bar = progressBar(data.total ? Math.round((data.doneCount / data.total) * 100) : 0, 'Progresso da simulação web');
    const setProgress = (doneCount) => {
      counter.textContent = `${doneCount}/${data.total} exercícios`;
      const i = bar.querySelector('i');
      if (i) i.style.width = `${data.total ? Math.round((doneCount / data.total) * 100) : 0}%`;
    };

    const page = el('main', { class: 'page websim-page' },
      el('a', { class: 'back', href: '#/pratica', text: 'Voltar à prática' }),
      el('div', { class: 'page-head' },
        el('div', { class: 'eyebrow', text: 'Aplicação de demonstração' }),
        el('h1', { text: 'Simulação web no navegador' }),
        el('p', { text: lab.intro })),
      el('div', { class: 'callout' },
        el('b', { text: 'Escopo da simulação' }),
        'Os cenários são fictícios e executados nesta página. O exercício de disponibilidade usa eventos sintéticos, sem tráfego de rede ou comandos de sistema. Somente o progresso é salvo na sua conta.'),
      el('div', { class: 'lab-progress' }, counter, bar));

    const scenarios = {
      'input-boundary': {
        example: 'Tela fictícia de autenticação · entrada de demonstração',
        vulnerable: 'A aplicação fictícia confundiu entrada e comando e simulou uma autenticação indevida.',
        protected: 'A entrada permaneceu como dado. A autenticação fictícia foi negada.',
      },
      'output-encoding': {
        example: 'Página fictícia de comentários · conteúdo de demonstração',
        vulnerable: 'O cenário representa conteúdo não codificado sendo interpretado como marcação. Esta simulação não executa HTML nem scripts.',
        protected: 'O conteúdo foi tratado como texto e não como marcação executável.',
      },
      'object-authorization': {
        example: 'Painel fictício · conta A e registro sem valor da conta B',
        vulnerable: 'A aplicação fictícia mostrou à conta A um registro de demonstração pertencente à conta B.',
        protected: 'O acesso ao registro fictício foi negado após verificar a conta e a permissão.',
      },
    };

    for (const task of lab.tasks) {
      if (task.id === 'availability-simulation') {
        const card = el('section', { class: `websim-card websim-availability${task.done ? ' done' : ''}` });
        const badge = el('span', { class: `lab-badge${task.done ? ' ok' : ''}`, text: task.done ? 'Concluído' : 'Pendente' });
        const mode = el('span', { class: 'websim-mode', text: 'Modo sem controle' });
        const stateLabel = el('span', { class: 'websim-state available', role: 'status', 'aria-live': 'polite', text: 'Disponível · simulado' });
        const meter = el('div', { class: 'websim-meter', role: 'meter', 'aria-label': 'Carga simulada processada', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' });
        const meterFill = el('i', { class: 'websim-meter-fill' });
        meter.append(meterFill);
        const metrics = el('p', { class: 'websim-metrics', text: 'Carga simulada: 0/100 unidades' });
        const timeline = el('ol', { class: 'websim-timeline', 'aria-label': 'Etapas da simulação', 'aria-live': 'polite' });
        const output = el('div', { class: 'websim-output', role: 'status', 'aria-live': 'polite', text: 'Copie a receita de exemplo, cole no campo e execute para acompanhar as mudanças ao vivo.' });
        const recipe = `{\n  "simulacao": "pico-sintetico",\n  "etapas": [15, 40, 65, 85, 100]\n}`;
        const recipeField = el('textarea', { id: 'availability-recipe', class: 'websim-code', rows: '6', maxlength: '2048', spellcheck: 'false', 'aria-describedby': 'availability-code-note' });
        const copyButton = el('button', { class: 'btn ghost small', type: 'button', text: 'Copiar receita de exemplo' });
        const runButton = el('button', { class: 'btn small', type: 'button', text: 'Executar ao vivo' });
        const cancelButton = el('button', { class: 'btn ghost small', type: 'button', text: 'Interromper', disabled: true });
        const defenseButton = el('button', { class: 'btn ghost small', type: 'button', 'aria-pressed': 'false', text: 'Aplicar controle de carga' });
        const restoreButton = el('button', { class: 'btn ghost small', type: 'button', text: 'Restaurar site fictício' });
        let protectedMode = false;
        let testedUnprotected = task.done;
        let testedProtected = task.done;
        let running = false;
        let saving = false;
        let runId = 0;
        let timer = null;
        let taskDone = task.done;

        const setControls = () => {
          const busy = running || saving;
          for (const control of [copyButton, recipeField, runButton, defenseButton, restoreButton]) control.disabled = busy;
          cancelButton.disabled = !running || saving;
        };
        const updateDisplay = (requested, step, total) => {
          const processed = protectedMode ? Math.min(requested, 55) : requested;
          const status = processed >= 90
            ? { className: 'offline', label: 'Indisponível · simulado' }
            : processed >= 65
              ? { className: 'degraded', label: 'Lento (degradado) · simulado' }
              : { className: 'available', label: 'Disponível · simulado' };
          stateLabel.className = `websim-state ${status.className}`;
          stateLabel.textContent = status.label;
          meter.setAttribute('aria-valuenow', String(processed));
          meterFill.className = `websim-meter-fill ${status.className}`;
          meterFill.style.width = `${processed}%`;
          metrics.textContent = protectedMode
            ? `Etapa ${step}/${total} · carga simulada ${requested}/100 · processada ${processed}/100`
            : `Etapa ${step}/${total} · carga simulada ${processed}/100`;
          timeline.append(el('li', {
            class: `websim-event ${status.className}`,
            text: `Etapa ${step}: carga simulada ${requested}/100 · ${status.label}`,
          }));
        };
        const saveCompletion = async () => {
          if (taskDone || !testedUnprotected || !testedProtected) return;
          saving = true;
          setControls();
          try {
            const result = await api(`/api/labs/${lab.id}/${task.id}`, { method: 'POST', body: { done: true } });
            taskDone = true;
            badge.textContent = 'Concluído';
            badge.classList.add('ok');
            card.classList.add('done');
            setProgress(result.doneCount);
            if (result.doneCount === result.total) toast('Simulação concluída: você comparou os cenários e observou a defesa ao vivo.', 'success');
          } catch (err) {
            output.textContent = `Não foi possível salvar o progresso: ${err.message}`;
            toast(err.message, 'error');
          } finally {
            saving = false;
            setControls();
          }
        };
        const parseRecipe = () => {
          if (recipeField.value.length > 2048) {
            return { error: 'A receita excede o limite de 2 KB. Use o exemplo ou reduza o número de etapas.' };
          }
          let value;
          try {
            value = JSON.parse(recipeField.value);
          } catch {
            return { error: 'A receita não é JSON válido. Copie o exemplo e cole no campo.' };
          }
          if (!value || Array.isArray(value) || typeof value !== 'object'
            || Object.keys(value).length !== 2
            || value.simulacao !== 'pico-sintetico'
            || !Array.isArray(value.etapas)
            || value.etapas.length < 2 || value.etapas.length > 8
            || value.etapas.some((step) => !Number.isInteger(step) || step < 0 || step > 100)
            || !value.etapas.some((step) => step >= 90)) {
            return { error: 'Use "simulacao": "pico-sintetico" e de 2 a 8 etapas inteiras entre 0 e 100. Inclua uma etapa de 90 ou mais para ver o site fictício ficar indisponível.' };
          }
          return { steps: value.etapas };
        };
        const runSimulation = (steps) => {
          running = true;
          setControls();
          timeline.replaceChildren();
          output.textContent = protectedMode
            ? 'Executando os eventos sintéticos com o controle ativado…'
            : 'Executando os eventos sintéticos sem controle…';
          const activeRun = ++runId;
          let index = 0;
          const nextStep = () => {
            if (activeRun !== runId) return;
            updateDisplay(steps[index], index + 1, steps.length);
            index += 1;
            if (index < steps.length) {
              timer = setTimeout(nextStep, 650);
              return;
            }
            running = false;
            timer = null;
            if (protectedMode) {
              testedProtected = steps.every((step) => Math.min(step, 55) < 65);
              output.textContent = 'Concluído. O limite reduziu a carga do site fictício; nenhuma requisição foi enviada.';
            } else {
              testedUnprotected = steps.some((step) => step >= 90);
              output.textContent = 'Sequência concluída. O site fictício passou a indisponível; nenhum servidor real foi afetado.';
            }
            setControls();
            saveCompletion();
          };
          nextStep();
        };

        copyButton.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(recipe);
            toast('Receita copiada. Cole-a no campo para executar.', 'success');
          } catch {
            recipeField.value = recipe;
            recipeField.focus();
            recipeField.select();
            toast('A cópia automática foi bloqueada; a receita foi selecionada. Use Ctrl+C.', 'info');
          }
        });
        runButton.addEventListener('click', () => {
          const parsed = parseRecipe();
          if (parsed.error) {
            output.textContent = parsed.error;
            toast(parsed.error, 'error');
            return;
          }
          runSimulation(parsed.steps);
        });
        cancelButton.addEventListener('click', () => {
          runId += 1;
          if (timer) clearTimeout(timer);
          timer = null;
          running = false;
          output.textContent = 'Simulação interrompida. O site fictício pode ser restaurado ou testado novamente.';
          setControls();
        });
        defenseButton.addEventListener('click', () => {
          protectedMode = !protectedMode;
          defenseButton.textContent = protectedMode ? 'Remover controle de carga' : 'Aplicar controle de carga';
          defenseButton.setAttribute('aria-pressed', String(protectedMode));
          mode.textContent = protectedMode ? 'Limite de carga ativado · simulado' : 'Modo sem limite';
          output.textContent = protectedMode
            ? 'Limite ativado: o site fictício processa no máximo 55/100 unidades neste modelo. Execute a receita para comparar.'
            : 'Limite removido. Execute a receita novamente para comparar.';
        });
        restoreButton.addEventListener('click', () => {
          stateLabel.className = 'websim-state available';
          stateLabel.textContent = 'Disponível · simulado';
          meter.setAttribute('aria-valuenow', '0');
          meterFill.className = 'websim-meter-fill';
          meterFill.style.width = '0%';
          metrics.textContent = 'Carga simulada: 0/100 unidades';
          timeline.replaceChildren();
          output.textContent = 'Site fictício restaurado. Pronto para uma nova execução.';
        });

        card.append(
          el('header', { class: 'websim-head' },
            el('div', {},
              el('h2', { text: task.goal }),
              el('p', { class: 'lab-meta', text: `${lab.level} · ${lab.target}` })),
            badge),
          el('p', { class: 'websim-intro', text: task.hint }),
          el('div', { class: 'websim-live' },
            el('div', { class: 'websim-live-head' },
              el('strong', { text: 'Site fictício · painel ao vivo' }),
              stateLabel),
            meter,
            metrics,
            timeline),
          el('div', { class: 'websim-recipe' },
            el('label', { for: 'availability-recipe', text: 'Copie a receita e cole aqui' }),
            el('p', { id: 'availability-code-note', class: 'websim-code-note', text: 'Cada número representa uma carga fictícia de 0 a 100. Neste modelo, até 64 o site fica disponível, de 65 a 89 fica lento e a partir de 90 fica indisponível. A receita é JSON, não código executável; nada é enviado pela rede.' }),
            el('pre', { class: 'websim-code-sample' }, el('code', { text: recipe })),
            recipeField,
            el('div', { class: 'websim-actions' }, copyButton, runButton, cancelButton, defenseButton, restoreButton)),
          output,
          el('details', { class: 'websim-defense' },
            el('summary', { text: 'Entender a defesa e os limites' }),
            el('p', { text: 'O limite simulado reduz a carga que o site fictício processa para, no máximo, 55/100. É apenas um modelo para explicar o conceito. Um DDoS real pode afetar várias camadas, inclusive a rede; esta demonstração não gera tráfego e não representa uma defesa completa.' })),
        );
        page.append(card);
        continue;
      }

      const scenario = scenarios[task.id];
      if (!scenario) continue;
      let protectedMode = false;
      let testedVulnerable = task.done;
      let testedProtected = task.done;
      const card = el('section', { class: `websim-card${task.done ? ' done' : ''}` });
      const mode = el('span', { class: 'websim-mode', text: 'Modo vulnerável · apenas simulado' });
      const output = el('div', { class: 'websim-output', role: 'status', 'aria-live': 'polite', text: 'Execute o teste simulado para observar o resultado fictício.' });
      const testButton = el('button', { class: 'btn small', type: 'button', text: 'Executar teste simulado' });
      const defenseButton = el('button', { class: 'btn ghost small', type: 'button', 'aria-pressed': 'false', text: 'Aplicar defesa' });
      const badge = el('span', { class: `lab-badge${task.done ? ' ok' : ''}`, text: task.done ? 'Concluído' : 'Pendente' });

      const recordCompletion = async () => {
        if (task.done || !testedVulnerable || !testedProtected) return;
        testButton.disabled = true;
        defenseButton.disabled = true;
        try {
          const result = await api(`/api/labs/${lab.id}/${task.id}`, { method: 'POST', body: { done: true } });
          task.done = true;
          badge.textContent = 'Concluído';
          badge.classList.add('ok');
          card.classList.add('done');
          setProgress(result.doneCount);
          if (result.doneCount === result.total) toast('Simulação concluída: você comparou todos os exercícios com suas defesas.', 'success');
        } catch (err) {
          toast(err.message, 'error');
          output.textContent += ' Não foi possível salvar o progresso; tente executar o teste novamente.';
        }
        testButton.disabled = false;
        defenseButton.disabled = false;
      };

      testButton.addEventListener('click', async () => {
        output.textContent = protectedMode ? scenario.protected : scenario.vulnerable;
        if (protectedMode) testedProtected = true;
        else testedVulnerable = true;
        await recordCompletion();
      });
      defenseButton.addEventListener('click', () => {
        protectedMode = !protectedMode;
        mode.textContent = protectedMode ? 'Modo protegido · apenas simulado' : 'Modo vulnerável · apenas simulado';
        defenseButton.textContent = protectedMode ? 'Remover defesa para comparar' : 'Aplicar defesa';
        defenseButton.setAttribute('aria-pressed', String(protectedMode));
        output.textContent = 'Modo alterado. Execute novamente o teste simulado para observar este resultado.';
      });

      card.append(
        el('header', { class: 'websim-head' },
          el('div', {},
            el('h2', { text: task.goal }),
            el('p', { class: 'lab-meta', text: `${lab.level} · ${lab.target}` })),
          badge),
        el('p', { class: 'websim-intro', text: task.hint }),
        el('div', { class: 'websim-preview' },
          el('span', { class: 'eyebrow', text: 'Aplicação fictícia' }),
          el('strong', { text: scenario.example }),
          mode),
        el('div', { class: 'websim-actions' }, testButton, defenseButton),
        output,
        el('details', { class: 'websim-defense' },
          el('summary', { text: 'Entender a defesa' }),
          el('p', { text: task.defense })),
      );
      page.append(card);
    }
    return [topbar('pratica'), page];
  }

  // ---------- Simulador ----------
  async function viewSimList() {
    const { scenarios } = await api('/api/sim');
    const sevOf = (lv) => (/b[aá]sic/i.test(lv) ? 'ok' : /avan/i.test(lv) ? 'crit' : 'warn');
    return [topbar('pratica'), el('main', { class: 'page' },
      el('div', { class: 'page-head' },
        el('a', { class: 'back', href: '#/pratica', text: '← Prática' }),
        el('h1', { text: 'Ache os sinais' }),
        el('p', { text: 'Clique nos trechos suspeitos de cada mensagem, escolha o que fazer e veja a correção comentada. Atenção: nem toda mensagem é golpe.' })),
      el('div', { class: 'sim-list' }, scenarios.map((s, i) => reveal(el('a', { class: 'sim-item', href: `#/pratica/simulador/${s.id}` },
        el('span', { class: 'sim-ch', text: s.channel }),
        el('span', { class: 't', text: s.title }),
        el('span', { class: `lvl vbadge ${sevOf(s.level)}`, text: s.level }),
        el('span', { class: `score${s.best === null ? '' : s.best >= 70 ? ' good' : ' low'}`, text: s.best === null ? 'novo' : `${s.best}%` })), i + 1))))];
  }

  async function viewSimRun(id) {
    const { scenario: s } = await api(`/api/sim/${encodeURIComponent(id)}`);
    const selected = new Set();
    const segEls = {};
    let graded = false;

    const msgCard = el('div', { class: 'sim-msg' },
      el('div', { class: 'sim-channel' }, el('span', { text: s.channel }), el('span', { text: 'Mensagem fictícia para exercício' })));
    for (const part of s.parts) {
      const row = el('div', { class: part.label ? 'sim-meta' : 'sim-para' });
      if (part.label) row.append(el('span', { class: 'sim-label', text: part.label }));
      const line = el('span', {});
      for (const seg of part.segs) {
        const b = el('span', { class: 'seg', role: 'button', tabindex: '0', 'aria-pressed': 'false', text: seg.text });
        const toggle = () => {
          if (graded) return;
          if (selected.has(seg.id)) selected.delete(seg.id); else selected.add(seg.id);
          b.classList.toggle('marked', selected.has(seg.id));
          b.setAttribute('aria-pressed', String(selected.has(seg.id)));
        };
        b.addEventListener('click', toggle);
        b.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } });
        segEls[seg.id] = b;
        line.append(b);
      }
      row.append(line);
      msgCard.append(row);
    }

    const decisionBox = el('fieldset', { class: 'q sim-decisions' },
      el('legend', {}, el('span', { class: 'qn', text: '2' }), 'O que você faz?'),
      s.decisions.map((d, j) => el('label', { class: 'opt' }, el('input', { type: 'radio', name: 'dec', value: String(j) }), el('span', { text: d }))));
    const resultBox = el('div', { class: 'sim-result', role: 'status' });
    const btn = el('button', { class: 'btn', type: 'button', text: 'Corrigir' });

    btn.addEventListener('click', async () => {
      const chosen = decisionBox.querySelector('input:checked');
      if (!chosen) { resultBox.replaceChildren(el('div', { class: 'quiz-msg error', text: 'Escolha uma conduta antes de corrigir.' })); return; }
      btn.disabled = true;
      try {
        const r = await api(`/api/sim/${encodeURIComponent(id)}`, { method: 'POST', body: { selected: [...selected], decision: Number(chosen.value) } });
        graded = true;
        msgCard.classList.add('graded');
        const foundFlags = new Set();
        for (const [sid, b] of Object.entries(segEls)) {
          const flag = r.segFlag[sid];
          const sel = selected.has(Number(sid));
          if (flag && sel) { b.classList.add('hit'); foundFlags.add(flag); } else if (flag) b.classList.add('miss'); else if (sel) b.classList.add('fp');
        }
        decisionBox.querySelectorAll('input').forEach((i) => { i.disabled = true; });
        const labels = decisionBox.querySelectorAll('.opt');
        r.decisions.forEach((d, j) => {
          if (d.correct) labels[j].classList.add('is-right');
          if (j === Number(chosen.value) && !d.correct) labels[j].classList.add('is-wrong');
          if (d.correct || j === Number(chosen.value)) labels[j].append(el('small', { class: 'explain', text: d.explain }));
        });
        const flagIds = Object.keys(r.flags);
        resultBox.replaceChildren(
          el('div', { class: `sim-score ${r.score >= 70 ? 'good' : 'low'}` },
            el('b', { text: `${r.score}%` }),
            el('span', { text: r.total
              ? `${r.found} de ${r.total} sinais encontrados · ${r.falsePositives} marcação(ões) indevida(s) · conduta ${r.decisionOk ? 'correta' : 'incorreta'}`
              : `Mensagem legítima · ${r.falsePositives} marcação(ões) indevida(s) · conduta ${r.decisionOk ? 'correta' : 'incorreta'}` })),
          el('div', { class: 'legend' },
            el('span', { class: 'seg hit', text: 'sinal encontrado' }), el('span', { class: 'seg miss', text: 'sinal que faltou' }), el('span', { class: 'seg fp', text: 'marcado sem motivo' })),
          flagIds.length ? el('ul', { class: 'flag-list' }, flagIds.map((f) => el('li', { class: foundFlags.has(f) ? 'ok' : 'no' }, r.flags[f]))) : null,
          el('div', { class: 'quiz-actions' },
            el('button', { class: 'btn ghost', type: 'button', onclick: () => route(), text: 'Tentar de novo' }),
            el('a', { class: 'btn ghost', href: '#/pratica/simulador', text: 'Outros cenários' })));
        btn.remove();
      } catch (err) {
        btn.disabled = false;
        resultBox.replaceChildren(el('div', { class: 'quiz-msg error', text: err.message }));
      }
    });

    return [topbar('pratica'), el('main', { class: 'page sim-page' },
      el('div', { class: 'page-head' },
        el('a', { class: 'back', href: '#/pratica/simulador', text: '← Cenários' }),
        el('div', { class: 'eyebrow', text: `Simulador · ${s.level}` }),
        el('h1', { text: s.title })),
      s.note ? el('div', { class: 'callout' }, el('b', { text: 'Dica' }), s.note) : null,
      el('p', { class: 'step-title' }, el('span', { class: 'qn', text: '1' }), 'Clique nos trechos que você considera suspeitos'),
      msgCard, decisionBox, btn, resultBox)];
  }

  // ---------- Flashcards ----------
  async function viewFlashcards() {
    const { cards } = await api('/api/flashcards');
    let order = cards.map((_, i) => i);
    let pos = 0;
    let flipped = false;
    const known = new Set();
    const front = el('div', { class: 'fc-face fc-front' });
    const back = el('div', { class: 'fc-face fc-back' });
    const card = el('button', { class: 'flashcard', type: 'button', 'aria-label': 'Virar cartão' }, front, back);
    const counter = el('div', { class: 'fc-counter' });
    const knownBtn = el('button', { class: 'btn ghost small', type: 'button' });
    const paint = () => {
      const c = cards[order[pos]];
      card.classList.toggle('flipped', flipped);
      front.replaceChildren(el('span', { class: 'eyebrow', text: 'Termo' }), el('strong', { text: c.term }), el('small', { text: 'clique ou aperte espaço para virar' }));
      back.replaceChildren(el('span', { class: 'eyebrow', text: c.term }), el('p', { text: c.def }), el('small', { text: c.source }));
      counter.textContent = `${pos + 1} / ${cards.length} · você marcou ${known.size} como "já sei"`;
      knownBtn.textContent = known.has(order[pos]) ? '✓ Já sei' : 'Marcar "já sei"';
    };
    const go = (d) => { pos = (pos + d + cards.length) % cards.length; flipped = false; paint(); };
    card.addEventListener('click', () => { flipped = !flipped; paint(); });
    knownBtn.addEventListener('click', () => { const i = order[pos]; if (known.has(i)) known.delete(i); else known.add(i); paint(); });
    const onKey = (e) => {
      if (!document.body.contains(card)) { document.removeEventListener('keydown', onKey); return; }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === ' ' && e.target !== card) { e.preventDefault(); flipped = !flipped; paint(); }
    };
    document.addEventListener('keydown', onKey);
    paint();
    return [topbar('pratica'), el('main', { class: 'page narrow-wide' },
      el('div', { class: 'page-head' },
        el('a', { class: 'back', href: '#/pratica', text: '← Prática' }),
        el('div', { class: 'eyebrow', text: 'Flashcards' }),
        el('h1', { text: 'Glossário em cartões' }),
        el('p', { text: `${cards.length} termos das duas formações. Use as setas ← → do teclado para navegar.` })),
      card,
      el('div', { class: 'fc-controls' },
        el('button', { class: 'btn ghost', type: 'button', onclick: () => go(-1), text: 'Anterior' }),
        knownBtn,
        el('button', { class: 'btn ghost', type: 'button', onclick: () => {
          order = order.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
          pos = 0; flipped = false; paint();
        }, text: 'Embaralhar' }),
        el('button', { class: 'btn', type: 'button', onclick: () => go(1), text: 'Próximo' })),
      counter)];
  }

  // ---------- Ficha de triagem (Anexo A.1) ----------
  const TRIAGE_CASES = [
    { id: 'livre', title: 'Caso livre (descreva o seu cenário fictício)', text: '' },
    { id: 'fatura', title: 'Fatura com conta bancária alterada', text: 'Uma fatura chega de fornecedor conhecido, mas a conta bancária foi alterada. O e-mail contém histórico verdadeiro e assinatura familiar.' },
    { id: 'numero', title: 'Contato que "mudou de número"', text: 'Um colaborador recebe por aplicativo uma mensagem de um contato conhecido dizendo que mudou de número e precisa de um código enviado ao aparelho. A foto e o nome parecem corretos, mas a conta é nova.' },
    { id: 'audio', title: 'Áudio do diretor pedindo pagamento', text: 'Uma mensagem de áudio aparentemente enviada por um diretor pede que o financeiro antecipe um pagamento.' },
  ];
  const TRIAGE_FIELDS = [
    ['id', 'ID do registro', 'Identificador interno único', 'input'],
    ['data', 'Data e hora', 'Data/hora com fuso', 'input'],
    ['canal', 'Canal', 'E-mail, SMS, chamada, mensageria, presencial', 'input'],
    ['descricao', 'Descrição objetiva', 'O que foi recebido ou observado, sem interpretação', 'textarea'],
    ['solicitacao', 'Solicitação apresentada', 'Pagamento, acesso, dado, código, instalação etc.', 'input'],
    ['indicadores', 'Indicadores', 'Urgência, segredo, divergência, anexo inesperado, exceção', 'textarea'],
    ['validacao', 'Validação independente', 'Canal oficial utilizado e resultado', 'textarea'],
    ['impacto', 'Impacto observado', 'Nenhum conhecido / potencial / confirmado', 'input'],
    ['classificacao', 'Classificação', 'Baixo / Moderado / Alto / Crítico (ou VCI-1 a VCI-5)', 'input'],
    ['acoes', 'Ações e responsável', 'Contenção, escalonamento e prazo', 'textarea'],
  ];

  function viewTriage() {
    const caseText = el('p', { class: 'case-text' });
    const select = el('select', { id: 'tc' }, TRIAGE_CASES.map((c) => el('option', { value: c.id, text: c.title })));
    const paintCase = () => {
      const c = TRIAGE_CASES.find((x) => x.id === select.value);
      caseText.textContent = c.text || 'Use um cenário inventado. Não registre dados reais de pessoas.';
    };
    select.addEventListener('change', paintCase);
    paintCase();

    const form = el('form', { class: 'triage', novalidate: true },
      TRIAGE_FIELDS.map(([name, label, hint, kind]) => el('div', { class: 'tf' },
        el('label', { for: `t-${name}`, text: label }),
        kind === 'textarea'
          ? el('textarea', { id: `t-${name}`, name, rows: 3, placeholder: hint, maxlength: 2000 })
          : el('input', { id: `t-${name}`, name, placeholder: hint, maxlength: 300, autocomplete: 'off' }))));

    const toText = () => {
      const c = TRIAGE_CASES.find((x) => x.id === select.value);
      const lines = ['VANTIS — FICHA DE TRIAGEM DE MENSAGEM (Anexo A.1)', 'EXERCÍCIO — CENÁRIO FICTÍCIO', '', `Caso: ${c.title}`];
      if (c.text) lines.push(c.text);
      lines.push('');
      for (const [name, label] of TRIAGE_FIELDS) lines.push(`${label}:`, `  ${(form.elements[name].value || '—').replace(/\n/g, '\n  ')}`, '');
      return lines.join('\n');
    };
    const download = () => {
      const blob = new Blob([toText()], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'ficha-de-triagem.txt' });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    return [topbar('pratica'), el('main', { class: 'page triage-page' },
      el('div', { class: 'page-head' },
        el('a', { class: 'back no-print', href: '#/pratica', text: '← Prática' }),
        el('div', { class: 'eyebrow', text: 'Anexo A.1' }),
        el('h1', { text: 'Ficha de triagem de mensagem' }),
        el('p', { text: 'Escolha um caso, preencha a ficha separando fatos de interpretações e baixe ou imprima o resultado.' })),
      el('div', { class: 'callout no-print' }, el('b', { text: 'Privacidade' }),
        'Nada do que você digitar aqui é enviado ao servidor nem salvo. Ao sair da página, o conteúdo é apagado.'),
      el('label', { for: 'tc', text: 'Caso fictício' }), select, caseText,
      form,
      el('div', { class: 'quiz-actions no-print' },
        el('button', { class: 'btn', type: 'button', onclick: download, text: 'Baixar (.txt)' }),
        el('button', { class: 'btn ghost', type: 'button', onclick: () => window.print(), text: 'Imprimir / PDF' }),
        el('button', { class: 'btn ghost', type: 'button', onclick: () => form.reset(), text: 'Limpar' })))];
  }

  // ---------- Admin: atividade de uma conta ----------
  async function viewAdminUser(id) {
    if (state.user.role !== 'admin') { location.hash = '#/'; return viewHome(); }
    const data = await api(`/api/admin/users/${encodeURIComponent(id)}/activity`);
    const u = data.user;
    const sig = data.signals;
    const isAdminTarget = u.role === 'admin';

    const revokeOne = isAdminTarget ? null : async (s) => {
      if (!(await confirmDialog('Encerrar esta sessão?', `@${u.username} em ${s.device}, ${s.location}, vai ser desconectado.`, 'Encerrar'))) return;
      try { await api(`/api/admin/sessions/${s.id}/revoke`, { method: 'POST' }); toast('Sessão encerrada.', 'success'); route(); } catch (err) { toast(err.message, 'error'); }
    };
    const revokeAll = async () => {
      if (!(await confirmDialog('Encerrar todas as sessões?', `@${u.username} vai ser desconectado de todos os dispositivos. A conta continua liberada.`, 'Encerrar todas'))) return;
      try { await api(`/api/admin/users/${u.id}/sessions/revoke`, { method: 'POST' }); toast(`Sessões de @${u.username} encerradas.`, 'success'); route(); } catch (err) { toast(err.message, 'error'); }
    };
    const revokeAccess = async () => {
      if (!(await confirmDialog('Revogar acesso?', `@${u.username} será desconectado e não poderá mais entrar até ser reativado.`, 'Revogar'))) return;
      try { await api(`/api/admin/users/${u.id}/revoke`, { method: 'POST' }); toast(`Acesso de @${u.username} revogado.`, 'success'); route(); } catch (err) { toast(err.message, 'error'); }
    };

    const LEVEL = {
      ok: ['Nenhum sinal de compartilhamento', 'Os acessos dos últimos dias são consistentes com uma única pessoa.'],
      attention: ['Vale acompanhar', 'Há variação de locais ou dispositivos. Pode ser normal (celular, trabalho, viagem), mas fique de olho.'],
      alert: ['Possível compartilhamento de login', 'Os acessos sugerem mais de uma pessoa usando a conta. Converse com o aluno antes de agir: os sinais são pistas, não prova.'],
    }[sig.level];

    const STATUS = { pending: 'Pendente', approved: 'Liberado', revoked: 'Revogado' };
    const fact = (n, one, many) => el('span', {}, el('b', { text: String(n) }), ` ${n === 1 ? one : many}`);
    return [topbar('admin'), el('main', { class: 'page' },
      el('a', { class: 'back', href: '#/admin', text: 'Voltar ao painel' }),
      el('header', { class: 'profile-hero' },
        el('span', { class: 'avatar xl', 'aria-hidden': 'true', text: (u.nickname || u.username).slice(0, 1).toUpperCase() }),
        el('div', {},
          el('h1', { text: u.nickname || `@${u.username}` }),
          el('p', { class: 'profile-sub' },
            el('span', { class: 'mono', text: `@${u.username}` }),
            el('span', { class: `pill ${u.status}`, text: STATUS[u.status] || u.status }),
            isAdminTarget ? el('span', { class: 'role-tag', text: 'Administrador' }) : null,
            el('span', { text: `Membro desde ${fmtDate(u.created_at)}` })))),

      el('section', { class: `signal-card ${sig.level}`, 'aria-live': 'polite' },
        el('div', {}, el('h2', { text: LEVEL[0] }), el('p', { text: LEVEL[1] })),
        sig.reasons.length ? el('ul', {}, sig.reasons.map((r) => el('li', { class: r.level, text: r.text }))) : null,
        el('div', { class: 'signal-facts' },
          fact(sig.activeSessions, 'sessão aberta', 'sessões abertas'),
          fact(sig.logins, `entrada em ${data.historyDays} dias`, `entradas em ${data.historyDays} dias`),
          fact(sig.cities, 'local', 'locais diferentes'),
          fact(sig.devices, 'dispositivo', 'dispositivos diferentes'))),

      el('section', { class: 'section' },
        el('div', { class: 'section-head' },
          el('div', {}, el('h2', { text: 'Sessões abertas' }), el('p', { text: 'Onde a conta está conectada neste momento.' })),
          isAdminTarget ? null : el('div', { class: 'form-actions' },
            el('button', { class: 'btn ghost small', type: 'button', onclick: revokeAll, text: 'Encerrar todas' }),
            u.status === 'approved' ? el('button', { class: 'btn danger small', type: 'button', onclick: revokeAccess, text: 'Revogar acesso' }) : null)),
        sessionList(data.sessions, revokeOne)),

      el('section', { class: 'section' },
        el('h2', { text: `Entradas nos últimos ${data.historyDays} dias` }),
        el('p', { text: 'Cada login registrado, do mais recente ao mais antigo.' }),
        historyTable(data.history),
        geoCredit(data.geo)))];
  }

  // ---------- Admin: avisos ----------
  function announcementsAdmin(list) {
    const form = el('form', { class: 'ann-form', novalidate: true },
      el('label', { for: 'at', text: 'Título' }),
      el('input', { id: 'at', name: 'title', maxlength: 120, required: true }),
      el('label', { for: 'ab', text: 'Mensagem' }),
      el('textarea', { id: 'ab', name: 'body', maxlength: 2000, rows: 3, required: true }),
      el('button', { class: 'btn', type: 'submit', style: 'margin-top:12px', text: 'Publicar aviso' }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setBusy(form, true);
      try { await api('/api/admin/announcements', { method: 'POST', body: { title: form.elements.title.value, body: form.elements.body.value } }); toast('Aviso publicado.', 'success'); route(); } catch (err) { setBusy(form, false); formMessage(form, 'error', err.message); }
    });
    return el('section', { class: 'section' },
      el('h2', { text: 'Avisos para os alunos' }),
      el('p', { text: 'Os 3 avisos mais recentes aparecem na tela inicial de todos.' }),
      el('div', { class: 'ann-admin' }, form,
        list.length ? el('div', { class: 'ann-list' }, list.map((a) => el('article', { class: 'announcement' },
          el('div', { class: 'meta', text: `${fmtDate(a.at)} · ${whoText(a.author, a.author_nickname)}` }),
          el('h3', { text: a.title }), el('p', { text: a.body }),
          el('button', { class: 'btn danger small', type: 'button', text: 'Apagar', onclick: async () => {
            if (!(await confirmDialog('Apagar aviso?', `"${a.title}" deixará de aparecer para os alunos.`, 'Apagar'))) return;
            try { await api(`/api/admin/announcements/${a.id}/delete`, { method: 'POST' }); toast('Aviso apagado.', 'success'); route(); } catch (err) { toast(err.message, 'error'); }
          } }))))
          : el('div', { class: 'empty', text: 'Nenhum aviso publicado.' })));
  }

  function siteFooter() {
    return el('footer', { class: 'site-foot' },
      el('span', { text: 'VANTIS Clandestine Intelligence' }),
      el('span', { text: 'Material de uso educacional e defensivo. Todos os cenários são fictícios.' }));
  }

  // ---------- Roteamento ----------
  function mount(nodes) {
    root.replaceChildren(...[].concat(nodes));
  }

  // Atalho de teclado/leitor de tela para pular o menu.
  const skipLink = () => el('a', {
    class: 'skip', href: '#main', text: 'Pular para o conteúdo',
    onclick: (e) => { e.preventDefault(); const m = document.getElementById('main'); if (m) m.focus(); },
  });

  // Barra fina no topo enquanto uma página carrega (só aparece se demorar).
  function loadBar() {
    let bar = document.getElementById('loadbar');
    if (!bar) { bar = el('div', { id: 'loadbar', class: 'loadbar', 'aria-hidden': 'true' }); document.body.append(bar); }
    return bar;
  }

  let routeSeq = 0;
  let firstRoute = true;
  async function route() {
    const seq = ++routeSeq;
    const hash = location.hash || '#/';
    const bar = loadBar();
    const slow = setTimeout(() => bar.classList.add('on'), 120);
    let m;
    try {
      let view;
      if ((m = hash.match(/^#\/c\/([a-z0-9-]+)\/([a-z0-9-]+)$/))) view = await viewModule(m[1], m[2]);
      else if (hash === '#/admin') view = await viewAdmin();
      else if ((m = hash.match(/^#\/admin\/u\/(\d{1,10})$/))) view = await viewAdminUser(m[1]);
      else if (hash === '#/buscar') view = await viewSearch();
      else if (hash === '#/salvos') view = await viewSaved();
      else if (hash === '#/pratica') view = await viewPractice();
      else if (hash === '#/pratica/revisao') view = await viewReview();
      else if (hash === '#/pratica/simulacao-web' || hash === '#/pratica/laboratorio') view = await viewWebSimulation();
      else if (hash === '#/pratica/simulador') view = await viewSimList();
      else if ((m = hash.match(/^#\/pratica\/simulador\/([a-z0-9-]+)$/))) view = await viewSimRun(m[1]);
      else if (hash === '#/pratica/flashcards') view = await viewFlashcards();
      else if (hash === '#/pratica/triagem') view = viewTriage();
      else if (hash === '#/perfil' || hash === '#/conta') view = await viewProfile();
      else view = await viewHome();
      if (seq !== routeSeq) return;
      mount([skipLink(), ...[].concat(view), siteFooter()]);
      const main = root.querySelector('main');
      if (main) { main.id = 'main'; main.tabIndex = -1; }
      const h1 = root.querySelector('h1');
      document.title = h1 && hash !== '#/' ? `${h1.textContent} · VANTIS` : 'VANTIS';
      window.scrollTo(0, 0);
      // Em navegação (não no carregamento inicial), leva o foco ao conteúdo para leitores de tela.
      if (!firstRoute && main) main.focus({ preventScroll: true });
      firstRoute = false;
    } catch (err) {
      if (seq !== routeSeq || err.status === 401) return;
      if (err.status === 403) { boot(); return; }
      mount([topbar(''), el('main', { class: 'page', id: 'main', tabindex: '-1' }, el('div', { class: 'center-card' },
        el('h1', { text: err.status === 404 ? 'Página não encontrada' : 'Não foi possível abrir' }), el('p', { text: err.message }),
        el('a', { class: 'btn', href: '#/', text: 'Voltar ao início' }))), siteFooter()]);
    } finally {
      clearTimeout(slow);
      if (seq === routeSeq) bar.classList.remove('on');
    }
  }

  function render() {
    document.title = 'VANTIS';
    if (!state.user) return mount(viewAuth('login'));
    if (state.user.status !== 'approved') return mount(viewPending());
    if (state.user.role === 'admin') {
      // Atualiza só o contador de pedidos no menu, sem redesenhar a página.
      api('/api/admin/users').then(({ users }) => setPendingBadge(users.filter((u) => u.status === 'pending').length)).catch(() => {});
    }
    route();
  }

  async function boot() {
    mount(el('div', { class: 'loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('span', { class: 'sr-only', text: 'Carregando' })));
    try { state.user = (await api('/api/me')).user; } catch { state.user = null; }
    render();
  }

  window.addEventListener('hashchange', () => { if (state.user && state.user.status === 'approved') route(); });
  boot();
})();
