'use strict';
// Simulador "Ache os sinais". Todas as mensagens, nomes, empresas e domínios são FICTÍCIOS
// (todos os domínios terminam em .example). Nenhum link funciona e
// nenhum campo pede senha: o jogador apenas marca trechos suspeitos e escolhe uma conduta.
// As respostas corretas ficam somente no servidor.
//
// parts: [{ label?, segs: [[texto, idDoSinal?], ...] }]
// flags: { idDoSinal: 'explicação' }
// decisions: [{ text, correct?, explain }]

const scenarios = [
  {
    id: 'senha-expirando', channel: 'E-mail', level: 'Básico',
    title: 'Sua senha expira hoje',
    parts: [
      { label: 'De', segs: [['Suporte de TI <suporte@'], ['vantis-acesso-seguro.example', 'dominio'], ['>']] },
      { label: 'Assunto', segs: [['URGENTE: sua senha expira em 2 horas', 'urgencia']] },
      { segs: [['Prezado usuário,', 'generico']] },
      { segs: [['Avisamos que sua senha corporativa expira hoje. '], ['Se ela não for renovada em até 2 horas, sua conta será bloqueada e você poderá perder os arquivos.', 'ameaca']] },
      { segs: [['Para continuar com acesso, '], ['clique no botão abaixo e informe seu usuário e senha atuais', 'credencial'], [' no portal.']] },
      { segs: [['[ RENOVAR SENHA AGORA ]', 'link']] },
      { segs: [['Atenciosamente,'], [' Equipe de Suporte']] },
    ],
    flags: {
      dominio: 'O endereço imita o nome da organização, mas não é o domínio oficial conhecido. Qualquer pessoa pode escolher o nome exibido.',
      urgencia: 'O prazo curto tenta impedir que você pare para conferir.',
      generico: 'A saudação não usa seu nome. Isso é comum em mensagens enviadas a muitas pessoas.',
      ameaca: 'A mensagem usa medo de bloqueio e perda de arquivos para forçar uma ação rápida.',
      credencial: 'Pede seu usuário e senha. Trocas de senha legítimas não devem solicitar a senha por e-mail.',
      link: 'O botão leva a outro lugar e não permite validar a mensagem pelo canal oficial.',
    },
    decisions: [
      { text: 'Clicar no botão para ver se o portal é oficial', explain: 'Clicar já é uma interação. Não use o link da mensagem para confirmá-la.' },
      { text: 'Não clicar, avisar a segurança e verificar pelo portal oficial que já conheço', correct: true, explain: 'Correto: não interaja, faça o reporte e use um canal separado.' },
      { text: 'Responder ao e-mail perguntando se a mensagem é verdadeira', explain: 'Responder pelo mesmo canal não confirma nada e pode mostrar que seu endereço está ativo.' },
      { text: 'Encaminhar aos colegas e perguntar se receberam', explain: 'Encaminhar espalha a mensagem suspeita. Use o canal oficial para reportar.' },
    ],
  },
  {
    id: 'taxa-entrega', channel: 'SMS', level: 'Básico',
    title: 'Taxa de entrega pendente',
    parts: [
      { label: 'De', segs: [['+55 11 9'], ['XXXX-XXXX (número desconhecido)', 'numero']] },
      { segs: [['EntregaJá: sua encomenda está retida. '], ['Há uma taxa pendente de R$ 3,90.', 'taxa']] },
      { segs: [['Pague em até 30 minutos', 'urgencia'], [' ou o pacote voltará para o remetente.']] },
      { segs: [['Pague aqui: '], ['encurta.example/xY7k2', 'link']] },
    ],
    flags: {
      numero: 'É um número pessoal desconhecido, não um canal oficial da transportadora.',
      taxa: 'Um valor baixo pode parecer menos suspeito, mas a cobrança inesperada pode ser usada para pedir dados de pagamento.',
      urgencia: 'O prazo curto tenta impedir que você confira no aplicativo oficial.',
      link: 'Um link encurtado esconde o endereço real.',
    },
    decisions: [
      { text: 'Pagar porque o valor é baixo', explain: 'O valor baixo pode ser parte da isca. O risco é entregar dados do cartão.' },
      { text: 'Abrir o link apenas para ver o rastreio', explain: 'Abrir o link já significa interagir com o contato suspeito.' },
      { text: 'Ignorar o link e conferir no aplicativo ou site oficial da loja ou transportadora, aberto por mim', correct: true, explain: 'Correto: confira a entrega por um canal separado e oficial.' },
      { text: 'Responder ao SMS pedindo mais informações', explain: 'Responder confirma que o número está ativo e mantém o contato com o fraudador.' },
    ],
  },
  {
    id: 'mudei-de-numero', channel: 'Mensageria', level: 'Básico',
    title: 'Amigo com número novo',
    parts: [
      { label: 'Contato', segs: [['"Lucas (novo)" — '], ['número não salvo, conta criada recentemente', 'numero']] },
      { segs: [['Oi! '], ['Mudei de número. Salva este aqui', 'mudanca'], [' 😅']] },
      { segs: [['Vai chegar um código de 6 dígitos no seu celular, '], ['me envie esse código agora?', 'codigo'], [' Preciso dele para recuperar minha conta.']] },
      { segs: [['Não conte a ninguém', 'segredo'], [', estou com vergonha de ter perdido o celular.']] },
      { segs: [['Envie rápido, pois expira em 1 minuto!', 'urgencia']] },
    ],
    flags: {
      numero: 'É uma conta nova com número não salvo. Nome e foto podem ser usados por outra pessoa.',
      mudanca: 'A mudança de número serve para afastar você do contato que já conhece.',
      codigo: 'O código enviado ao seu celular serve para acessar sua conta. Nunca informe esse código.',
      segredo: 'Pedir segredo tenta impedir que você consulte outra pessoa.',
      urgencia: 'A pressa tenta impedir a confirmação por outro canal.',
    },
    decisions: [
      { text: 'Enviar o código porque a foto é do Lucas', explain: 'Foto e nome podem ser copiados. O código pode dar acesso à sua conta.' },
      { text: 'Não enviar o código, ligar para o número antigo do Lucas e denunciar a conta nova', correct: true, explain: 'Correto: confirme pelo número que já conhece e faça o reporte.' },
      { text: 'Pedir que ele envie um áudio antes', explain: 'Um áudio pode ser gravado ou criado por computador e não prova quem está falando.' },
      { text: 'Enviar apenas metade do código', explain: 'Não compartilhe o código, nem parte dele.' },
    ],
  },
  {
    id: 'fornecedor-conta', channel: 'E-mail', level: 'Avançado',
    title: 'Fornecedor muda conta bancária (BEC)',
    parts: [
      { label: 'De', segs: [['Financeiro — Gráfica Horizonte <financeiro@graficahorizonte.example>']] },
      { label: 'Assunto', segs: [['Re: Fatura 0457 — novos dados para pagamento']] },
      { segs: [['Bom dia, Ana! Como combinamos na reunião de terça sobre o projeto da revista, segue a fatura 0457.']] },
      { segs: [['Avisamos que '], ['nossa conta bancária mudou', 'conta'], ['. Por favor, '], ['pague na nova conta abaixo', 'fluxo'], [' e ignore a conta anterior.']] },
      { segs: [['Estamos em auditoria. '], ['Não ligue para nosso telefone fixo', 'impedir'], [' e trate o assunto apenas por este e-mail.']] },
      { segs: [['O pagamento deve ser feito hoje', 'urgencia'], [' para não atrasar a entrega.']] },
      { segs: [['Att., Roberto — Financeiro']] },
    ],
    flags: {
      conta: 'Trocar dados bancários é uma mudança de alto risco, mesmo que o e-mail pareça correto. A conta do remetente pode estar comprometida.',
      fluxo: 'O pedido manda pagar fora dos dados já cadastrados e aprovados.',
      impedir: 'A mensagem tenta impedir a confirmação pelo telefone ou canal já cadastrado.',
      urgencia: 'A pressa tenta evitar a dupla aprovação.',
    },
    decisions: [
      { text: 'Pagar porque o domínio parece correto e a mensagem cita uma reunião real', explain: 'Domínio correto e detalhes reais não comprovam o pedido. A conta do fornecedor pode estar comprometida.' },
      { text: 'Responder ao e-mail pedindo um comprovante da nova conta', explain: 'Se a conta estiver comprometida, o fraudador pode responder em nome do fornecedor.' },
      { text: 'Suspender a alteração, confirmar pelo contato já cadastrado do fornecedor e pedir dupla aprovação à equipe de segurança', correct: true, explain: 'Correto: confirme em outro canal, suspenda o pagamento e peça revisão.' },
      { text: 'Pagar metade agora e confirmar o restante depois', explain: 'Não faça nenhum pagamento antes da confirmação independente.' },
    ],
  },
  {
    id: 'central-seguranca', channel: 'Ligação (transcrição)', level: 'Intermediário',
    title: 'Central de segurança do banco',
    parts: [
      { label: 'Identificador', segs: [['"Banco Aurora — Segurança" ', 'identificador'], ['(número parecido com o do cartão)']] },
      { segs: [['Atendente: Boa tarde, aqui é da central de segurança do Banco Aurora. '], ['Encontramos uma compra suspeita de R$ 4.870 no seu cartão agora há pouco.', 'medo']] },
      { segs: [['Atendente: Para cancelar, '], ['preciso que você informe o código que acabou de chegar por SMS', 'codigo'], ['.']] },
      { segs: [['Atendente: '], ['Não desligue, ou a compra será aprovada automaticamente', 'impedir'], ['.']] },
      { segs: [['Atendente: Também vou precisar da '], ['senha do cartão para validar o estorno', 'senha'], ['.']] },
    ],
    flags: {
      identificador: 'Nome e número exibidos em chamadas podem ser falsificados.',
      medo: 'O valor alto e a compra recente buscam provocar medo e pressa.',
      codigo: 'Nunca diga a outra pessoa o código de uso único recebido por SMS.',
      impedir: 'Proibir o desligamento impede que você volte pelo número oficial.',
      senha: 'Bancos não pedem a senha do cartão por telefone.',
    },
    decisions: [
      { text: 'Informar o código para cancelar a compra rápido', explain: 'Esse código pode autorizar a própria operação fraudulenta.' },
      { text: 'Desligar e ligar pelo número oficial no verso do cartão ou no aplicativo do banco', correct: true, explain: 'Correto: encerre a ligação e use um canal oficial conhecido.' },
      { text: 'Pedir o nome e a matrícula do atendente e depois informar os dados', explain: 'Nome e matrícula podem ser inventados e não provam a identidade.' },
      { text: 'Informar apenas a senha e não o código', explain: 'Não informe senha nem código.' },
    ],
  },
  {
    id: 'treinamento-rh', channel: 'E-mail', level: 'Intermediário',
    title: 'Convite de treinamento do RH',
    note: 'Nem toda mensagem é golpe. Marque apenas o que parecer suspeito.',
    parts: [
      { label: 'De', segs: [['Recursos Humanos <rh@vantis.example>']] },
      { label: 'Assunto', segs: [['Treinamento anual de segurança — inscrições abertas']] },
      { segs: [['Olá, equipe!']] },
      { segs: [['As inscrições para o treinamento anual de segurança estão abertas até o fim do mês.']] },
      { segs: [['Para se inscrever, use o favorito habitual para abrir o portal interno'], [' e procure "Treinamentos". Este e-mail não tem links.']] },
      { segs: [['Se tiver dúvidas, ligue para o RH pelo ramal publicado no diretório oficial.']] },
      { segs: [['Abraços, equipe de RH']] },
    ],
    flags: {},
    decisions: [
      { text: 'Reportar como phishing e apagar', explain: 'Não há sinais suspeitos: não pede dados, não tem link, dá um prazo razoável e manda usar um canal oficial.' },
      { text: 'Acessar o portal interno pelo favorito habitual quando for conveniente', correct: true, explain: 'Correto: a mensagem usa o canal oficial e não pede dados nem cria urgência.' },
      { text: 'Responder pedindo o link direto', explain: 'Isso não é necessário. A mensagem já mostra um caminho seguro pelo favorito do portal.' },
      { text: 'Ignorar todos os e-mails do RH a partir de agora', explain: 'Desconfiar de tudo também atrapalha. Analise cada mensagem pelos sinais presentes.' },
    ],
  },
];

// Atribui IDs numéricos aos trechos e monta versões pública e privada.
for (const s of scenarios) {
  let n = 0;
  s.segIndex = {}; // segId -> flagId | null
  s.publicParts = s.parts.map((part) => ({
    label: part.label || null,
    segs: part.segs.map(([text, flag]) => {
      const id = n++;
      s.segIndex[id] = flag || null;
      return { id, text };
    }),
  }));
}

function publicScenario(s) {
  return {
    id: s.id, channel: s.channel, level: s.level, title: s.title, note: s.note || null,
    parts: s.publicParts,
    decisions: s.decisions.map((d) => d.text),
  };
}

function gradeScenario(s, selected, decision) {
  const sel = new Set((Array.isArray(selected) ? selected : []).filter((x) => Number.isInteger(x) && x in s.segIndex));
  const flagIds = Object.keys(s.flags);
  const foundFlags = new Set();
  let falsePositives = 0;
  for (const id of sel) {
    const f = s.segIndex[id];
    if (f) foundFlags.add(f); else falsePositives++;
  }
  const dec = s.decisions[decision];
  const decisionOk = !!(dec && dec.correct);
  // 60% pelos sinais (descontando marcações indevidas) + 40% pela conduta.
  let signalScore;
  if (flagIds.length === 0) signalScore = Math.max(0, 1 - falsePositives * 0.25);
  else signalScore = Math.max(0, (foundFlags.size - falsePositives * 0.5) / flagIds.length);
  const score = Math.round(Math.min(1, signalScore) * 60 + (decisionOk ? 40 : 0));

  const segFlag = {};
  for (const [id, f] of Object.entries(s.segIndex)) if (f) segFlag[id] = f;
  return {
    score,
    found: foundFlags.size,
    total: flagIds.length,
    falsePositives,
    decisionOk,
    segFlag,                              // quais trechos eram sinais
    flags: s.flags,                       // explicações
    decisions: s.decisions.map((d) => ({ text: d.text, correct: !!d.correct, explain: d.explain })),
  };
}

module.exports = { scenarios, publicScenario, gradeScenario };
