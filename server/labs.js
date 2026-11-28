'use strict';
// Progresso da simulação web: os cenários usam dados fictícios e não geram tráfego de rede.
const { db, audit } = require('./db');

const t = (id, goal, hint, defense) => ({ id, goal, hint, defense });

const labs = [{
  id: 'browser-web',
  title: 'Simulação web no navegador',
  level: 'Básico',
  target: 'Aplicação fictícia',
  intro: 'Estude quatro situações fictícias e compare cada falha com sua defesa. A atividade ao vivo sobre disponibilidade muda apenas o painel desta página.',
  tasks: [
    t(
      'input-boundary',
      'Injeção: quando uma entrada vira parte de um comando',
      'Veja o que pode acontecer quando um site mistura o que a pessoa digita com uma instrução do sistema.',
      'Mantenha os dados separados dos comandos usando consultas parametrizadas. Confira também a identidade da pessoa no servidor.',
    ),
    t(
      'output-encoding',
      'XSS: exibir conteúdo como texto, não como código',
      'O exemplo mostra por que um site deve tratar comentários e outros conteúdos como texto antes de exibi-los.',
      'Converta caracteres especiais para que o navegador os mostre como texto. Uma Política de Segurança de Conteúdo (CSP) pode ajudar, mas não substitui esse cuidado. Nada é executado nesta simulação.',
    ),
    t(
      'object-authorization',
      'Autorização: conferir quem pode ver cada registro',
      'A conta fictícia A tenta abrir um registro de demonstração que pertence à conta B.',
      'Antes de mostrar ou alterar um registro, o servidor deve conferir quem fez o pedido e se essa pessoa tem permissão. Não confie apenas no identificador enviado pelo navegador.',
    ),
    t(
      'availability-simulation',
      'Disponibilidade: observar como o site reage a um pico de uso',
      'Copie o exemplo, cole no campo e execute. O painel do site fictício muda ao vivo; os números são inventados pelo simulador e não são requisições.',
      'Limites de uso e capacidade ajudam a manter um serviço disponível. Este exercício mostra um controle simples: não representa todas as defesas necessárias contra um DDoS e não gera tráfego.',
    ),
  ],
}];

const TOTAL_TASKS = labs.reduce((count, lab) => count + lab.tasks.length, 0);
const taskExists = (labId, taskId) => {
  const lab = labs.find((item) => item.id === labId);
  return !!(lab && lab.tasks.some((task) => task.id === taskId));
};

async function labsForUser(userId) {
  const validTasks = new Set(labs.flatMap((lab) => lab.tasks.map((task) => `${lab.id}/${task.id}`)));
  const done = new Set((await db.prepare('SELECT lab_id, task_id FROM lab_progress WHERE user_id = ?').all(userId))
    .map((row) => `${row.lab_id}/${row.task_id}`)
    .filter((key) => validTasks.has(key)));
  const result = labs.map((lab) => ({
    id: lab.id, title: lab.title, level: lab.level, target: lab.target, intro: lab.intro,
    tasks: lab.tasks.map((task) => ({ ...task, done: done.has(`${lab.id}/${task.id}`) })),
  }));
  return { labs: result, doneCount: done.size, total: TOTAL_TASKS };
}

/** Retorna true se tratou a rota. */
async function handleLabs(ctx) {
  const { method, p, req, res, readJson, json, httpError, requireApproved } = ctx;
  let match;

  if (method === 'GET' && p === '/api/labs') {
    const user = requireApproved();
    json(res, 200, await labsForUser(user.id));
    return true;
  }

  if (method === 'POST' && (match = p.match(/^\/api\/labs\/([a-z0-9-]{1,40})\/([a-z0-9-]{1,40})$/))) {
    const user = requireApproved();
    const [, labId, taskId] = match;
    if (!taskExists(labId, taskId)) throw httpError(404, 'Exercício não encontrado.');
    const { done } = await readJson(req);
    if (typeof done !== 'boolean') throw httpError(400, 'Estado de conclusão inválido.');
    let newlyCompleted = false;
    if (done) {
      const result = await db.prepare('INSERT INTO lab_progress (user_id, lab_id, task_id, done_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, lab_id, task_id) DO NOTHING')
        .run(user.id, labId, taskId, Date.now());
      newlyCompleted = result.changes > 0;
    } else {
      await db.prepare('DELETE FROM lab_progress WHERE user_id = ? AND lab_id = ? AND task_id = ?').run(user.id, labId, taskId);
    }
    const result = await labsForUser(user.id);
    if (newlyCompleted && result.doneCount === result.total) await audit(user.username, 'concluiu a simulação web', null);
    json(res, 200, { ok: true, doneCount: result.doneCount, total: result.total });
    return true;
  }

  return false;
}

module.exports = { handleLabs };
