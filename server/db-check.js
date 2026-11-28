'use strict';
// Verificação rápida da conexão com o banco (somente leitura).
// Uso: npm run db:check
const dbmod = require('./db');

const CAUSES = {
  '28P01': 'Senha incorreta. Pegue a senha atual em Supabase > Settings > Database (ou clique em "Reset database password") e coloque no .env.',
  '28000': 'Usuário/autenticação inválidos. Confira o usuário no formato postgres.SEU_PROJECT_REF.',
  'ENOTFOUND': 'Host não encontrado. Confira o endereço do pooler na URL.',
  'ETIMEDOUT': 'Tempo esgotado ao conectar. Confira a porta (6543 no pooler) e sua rede.',
  'SELF_SIGNED_CERT_IN_CHAIN': 'Problema de certificado TLS. Rode a versão atual (o SSL já foi ajustado) ou defina PGSSL_CA_FILE.',
};

(async () => {
  if (!dbmod.isPostgres) {
    console.log('Modo SQLite local (sem DATABASE_URL no .env). Nada a verificar no Postgres.');
    return;
  }
  try {
    await dbmod.ready();
    const tables = await dbmod.db.prepare(
      "SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public'").get();
    console.log('Conexão OK com o Supabase.');
    console.log(`Tabelas no schema public: ${tables.n}`);
    if (Number(tables.n) === 0) {
      console.log('Atenção: nenhuma tabela encontrada. Aplique supabase/migrations/*.sql no banco (SQL Editor do Supabase).');
    } else {
      try {
        const users = await dbmod.db.prepare('SELECT count(*) AS n FROM users').get();
        console.log(`Usuários cadastrados: ${users.n}`);
      } catch {
        console.log('Tabela "users" ainda não existe. Aplique supabase/migrations/*.sql no banco.');
      }
    }
  } catch (e) {
    const cause = CAUSES[e.code] || 'Erro ao conectar.';
    console.error(`Falha na conexão (${e.code || 'sem código'}): ${e.message}`);
    console.error(`Provável causa: ${cause}`);
    process.exitCode = 1;
  } finally {
    try { await dbmod.close(); } catch { /* ignora */ }
  }
})();
