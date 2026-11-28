'use strict';
// Função serverless da Vercel: recebe todas as rotas /api/* e repassa ao handler do servidor.
// Os arquivos estáticos (index.html, app.js, styles.css, vantis.webp) são servidos direto da
// pasta public/ pela CDN da Vercel — não passam por aqui.
const { handler, ready } = require('../server/server');

let warmed = null;
function connectOnce() {
  if (!warmed) warmed = ready().catch((error) => { warmed = null; throw error; });
  return warmed;
}

module.exports = async (req, res) => {
  try {
    await connectOnce();
    return await handler(req, res);
  } catch (error) {
    console.error('[api] falha ao atender requisição:', error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Erro interno.' }));
    }
  }
};
