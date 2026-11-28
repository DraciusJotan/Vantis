'use strict';
// Gerenciamento de administradores pela linha de comando do servidor.
// Administradores NÃO podem ser criados pelo site — só por quem tem acesso ao servidor.
//
//   npm run admin -- create <usuario>    cria um administrador (pede a senha)
//   npm run admin -- promote <usuario>   transforma um usuário existente em administrador
//   npm run admin -- demote <usuario>    transforma um administrador em aluno
//   npm run admin -- reset <usuario>     redefine a senha (pede a nova senha) e encerra sessões
//   npm run admin -- list                lista administradores
const readline = require('node:readline');
const { db, audit, ready, close } = require('./db');
const auth = require('./auth');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

async function askNewPassword() {
  const p1 = await askHidden('Nova senha: ');
  const err = auth.validatePassword(p1);
  if (err) throw new Error(err);
  const p2 = await askHidden('Repita a senha: ');
  if (p1 !== p2) throw new Error('As senhas não coincidem.');
  return auth.hashPassword(p1);
}

async function main() {
  await ready();
  const [cmd, username] = process.argv.slice(2);
  const needUser = ['create', 'promote', 'demote', 'reset', 'privacy'].includes(cmd);
  if (needUser && !auth.validateUsername(username || '')) throw new Error('Informe um nome de usuário válido (3–32 caracteres: letras, números, . _ -).');
  const row = username ? await db.prepare('SELECT * FROM users WHERE username = ?').get(username) : null;

  switch (cmd) {
    case 'create': {
      if (row) throw new Error('Usuário já existe. Use "promote" para torná-lo administrador.');
      const hash = await askNewPassword();
      await db.prepare("INSERT INTO users (username, pass_hash, role, status, created_at, approved_at) VALUES (?, ?, 'admin', 'approved', ?, ?)")
        .run(username, hash, Date.now(), Date.now());
      await audit('servidor', 'criou o administrador', username);
      console.log(`Administrador "${username}" criado.`);
      break;
    }
    case 'promote':
      if (!row) throw new Error('Usuário não encontrado.');
      await db.prepare("UPDATE users SET role = 'admin', status = 'approved', approved_at = COALESCE(approved_at, ?) WHERE id = ?").run(Date.now(), row.id);
      await audit('servidor', 'promoveu a administrador', row.username);
      console.log(`"${row.username}" agora é administrador.`);
      break;
    case 'demote':
      if (!row) throw new Error('Usuário não encontrado.');
      await db.prepare("UPDATE users SET role = 'student' WHERE id = ?").run(row.id);
      await auth.destroyUserSessions(row.id);
      await audit('servidor', 'removeu privilégio de administrador de', row.username);
      console.log(`"${row.username}" agora é aluno.`);
      break;
    case 'reset': {
      if (!row) throw new Error('Usuário não encontrado.');
      const hash = await askNewPassword();
      await db.prepare('UPDATE users SET pass_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?').run(hash, row.id);
      await auth.destroyUserSessions(row.id);
      await audit('servidor', 'redefiniu a senha de', row.username);
      console.log(`Senha de "${row.username}" redefinida.`);
      break;
    }
    case 'privacy': {
      // npm run admin -- privacy <usuario> on|off
      const mode = process.argv[4];
      if (!row) throw new Error('Usuário não encontrado.');
      if (mode !== 'on' && mode !== 'off') throw new Error('Use: npm run admin -- privacy <usuario> on|off');
      await db.prepare('UPDATE users SET hide_activity = ? WHERE id = ?').run(mode === 'on' ? 1 : 0, row.id);
      console.log(mode === 'on'
        ? `Privacidade ligada: os acessos de "${row.username}" aparecem como desconhecidos para as outras contas.`
        : `Privacidade desligada para "${row.username}".`);
      break;
    }
    case 'list': {
      const admins = await db.prepare("SELECT username, created_at FROM users WHERE role = 'admin' ORDER BY created_at").all();
      if (!admins.length) console.log('Nenhum administrador.');
      for (const a of admins) console.log(`- ${a.username}  (desde ${new Date(a.created_at).toLocaleString('pt-BR')})`);
      break;
    }
    default:
      console.log('Uso: npm run admin -- <create|promote|demote|reset|list> [usuario]  |  privacy <usuario> on|off');
  }
}

main().catch((e) => { console.error('Erro:', e.message); process.exitCode = 1; }).finally(() => close());
