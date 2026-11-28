# VANTIS — Plataforma de estudos

Site de estudos de cibersegurança (engenharia social e manipulação social) com **uma única porta de entrada**:
qualquer pessoa pode solicitar acesso, mas só vê o conteúdo depois que um administrador libera.

Feito em **Node.js + HTML/CSS/JavaScript puro**. O PostgreSQL usa o driver oficial `pg`; o modo local continua usando SQLite embutido no Node.

## Como rodar

Requer **Node.js 22.13 ou superior** (testado no 24).

```powershell
npm install
npm run admin -- create SEU_USUARIO     # cria o 1º administrador (pede a senha)
npm run admin -- create USUARIO_DO_2    # cria o 2º administrador
npm start                               # abre em http://127.0.0.1:3000
```

Sem `DATABASE_URL`, o site usa o SQLite em `data/vantis.db`. Com `DATABASE_URL` em `.env`, usa PostgreSQL.

Outros comandos de administração (só pelo servidor):

| Comando | O que faz |
|---|---|
| `npm run admin -- list` | lista os administradores |
| `npm run admin -- promote <usuario>` | transforma um aluno em administrador |
| `npm run admin -- demote <usuario>` | tira o privilégio de administrador |
| `npm run admin -- reset <usuario>` | redefine a senha e encerra as sessões |
| `npm run admin -- privacy <usuario> on\|off` | acessos da conta aparecem como "desconhecido" para as outras contas (inclusive admins) |

## Fluxo de acesso

1. A pessoa abre o site e digita usuário e senha. Se o usuário ainda não existe, o site reconhece que é um **primeiro acesso** e pede para confirmar a senha (e uma nota opcional) para solicitar acesso.
2. A conta fica **pendente** — ela consegue entrar, mas só vê "Acesso em análise".
3. Um administrador entra, vai em **Painel** e clica em **Liberar** (ou **Recusar**).
4. A qualquer momento o admin pode **Revogar** (desconecta na hora) ou **Excluir** a conta.
5. Tudo fica registrado no **Histórico de ações**.

## Recursos

| Área | O que tem |
|---|---|
| **Estudos** | 3 formações, 46 módulos, estudos de caso, exercícios com gabarito, busca e progresso por aluno |
| **Pentest e simulação web** | Formação de segurança ofensiva com foco defensivo: metodologia, falhas web, sessões, rede, nuvem e blue team. Inclui cenários fictícios interativos e uma demonstração ao vivo de disponibilidade com eventos sintéticos locais, sem gerar tráfego de rede |
| **Quizzes** | 38 módulos com quiz; ≥ 70% conclui o módulo automaticamente; questões erradas entram em revisão espaçada |
| **Simulador** | 6 mensagens fictícias (e-mail, SMS, mensageria, ligação, BEC e uma legítima): marcar sinais + escolher conduta |
| **Flashcards** | Glossário das duas formações em cartões |
| **Busca e biblioteca pessoal** | Busca no conteúdo publicado; favoritos e notas privadas por módulo |
| **Metas de estudo** | Meta opcional de módulos por período móvel de 7 dias |
| **Ficha de triagem** | Modelo do Anexo A.1 para preencher, baixar (.txt) ou imprimir — nada é enviado ao servidor |
| **Avisos** | Admins publicam recados que aparecem na tela inicial |
| **Perfil** | Menu da conta no avatar; página com progresso, apelido, meta opcional, troca de senha, sessões abertas (dispositivo, local, estado) e entradas recentes |
| **Atividade (admin)** | Sessões e entradas dos últimos 30 dias de cada conta, com alerta automático de possível compartilhamento de login |

### Localização e detecção de compartilhamento

- O local de cada acesso vem de uma base **offline** (DB-IP Lite, CC BY 4.0). Nenhum IP é enviado a terceiros.
- **Dois níveis** (variável `VANTIS_GEO_LEVEL`): `country` (padrão — ~4,6 MB, mostra o país, leve o bastante para hosts grátis) ou `city` (~86 MB, mostra a cidade; só compensa onde há disco persistente).
- **Atualiza sozinha**: ao ligar e a cada 12 h, o servidor verifica se saiu a base do mês e a importa em segundo plano, sem derrubar o site. Se a internet falhar, continua com a base anterior. Trocar o nível reconstrói a base no próximo ciclo.
- Alertas: sessões abertas ao mesmo tempo em lugares distantes, "viagem impossível" entre duas entradas, e muitos locais/dispositivos diferentes em 30 dias. São **pistas**, não prova.
- Em execução local tudo aparece como "Rede local". Em um servidor persistente, a cidade aproximada depende da base offline; na Vercel ela fica indisponível, pois o disco da função não é persistente.

Gabaritos dos questionários e do simulador ficam **somente no servidor**, e as alternativas são embaralhadas em ordem fixa por aluno.

## Segurança e proteção contra vazamento

- **Conteúdo fica só no servidor** (`server/content.js`). Ele nunca está em arquivo público; a API só entrega para contas aprovadas. Ver o código-fonte da página não revela nada.
- **Senhas com scrypt** + salt aleatório e comparação em tempo constante. Política: 4+ caracteres e pelo menos uma letra maiúscula (máximo de 128 caracteres).
- **Sessões**: token aleatório de 256 bits em cookie `HttpOnly`, `SameSite=Strict` (e `Secure` + prefixo `__Host-` em produção). O banco guarda só o **hash** do token. Expira com 2h sem uso ou 12h no total. Revogar/trocar senha derruba todas as sessões.
- **Força bruta**: limite por IP (10 logins/15 min) + bloqueio da conta por 15 min após 5 erros.
- No PostgreSQL, o limite por IP é compartilhado entre instâncias da Vercel; o banco guarda um HMAC derivado da conexão secreta, não o IP completo.
- **Sem enumeração de usuários**: a mensagem e o tempo de resposta são iguais para usuário inexistente ou senha errada.
- **CSRF**: cookie `SameSite=Strict` + cabeçalho obrigatório `X-Vantis` em toda ação.
- **XSS**: CSP rígida (nenhum script inline ou externo) e todo texto inserido via `textContent`.
- **Cabeçalhos**: `X-Frame-Options`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, HSTS em produção, `noindex` (não aparece no Google).
- **Minimização de dados**: usuário, hash da senha e nota opcional. Sem e-mail, telefone ou CPF. O IP **nunca é guardado inteiro**: só mascarado (`189.45.x.x`) junto do local aproximado; o histórico de entradas é apagado após 30 dias. Uma conta pode ter a atividade ocultada das demais com `npm run admin -- privacy <usuario> on`.
- **Admins não são criados pelo site**: só pela linha de comando do servidor. Um admin também não consegue revogar outro admin pelo painel.

## Publicar na Vercel com Supabase

O deploy usa uma função Node em `api/`, arquivos estáticos em `public/` e PostgreSQL no Supabase. A Vercel não precisa nem deve gravar dados em disco local.

1. Crie um projeto Supabase. No **SQL Editor**, execute o arquivo `supabase/migrations/202611270001_initial_schema.sql`. Ele cria as tabelas, índices, comparações de usuário sem diferenciar maiúsculas/minúsculas e ativa RLS sem políticas públicas. O backend conecta ao PostgreSQL; o navegador não recebe a senha do banco nem uma chave `service_role`.
2. Selecione **Transaction pooler** em Supabase → **Connect** e use a URL fornecida (normalmente porta `6543`). Esse modo é apropriado para funções serverless. O driver usa consultas sem prepared statements nomeadas e valida o certificado TLS.
3. Na Vercel, importe este projeto e configure as variáveis de ambiente em **Settings → Environment Variables**:

   | Variável | Valor | Para quê |
   |---|---|---|
   | `DATABASE_URL` | URL privada do Transaction pooler | Conexão com o Supabase; mantenha como segredo |
   | `TRUST_PROXY` | `1` | Usa o IP encaminhado pela Vercel para aplicar os limites por IP |

   A Vercel define `NODE_ENV=production` no deploy de produção. O `vercel.json` aponta os arquivos estáticos para `public/` e mantém os cabeçalhos de segurança. A versão de Node está limitada a 22–24.
4. Faça o deploy. `api/[...path].js` encaminha as rotas da API para o servidor; as páginas e os arquivos públicos continuam estáticos.
5. Crie o primeiro administrador **depois** da importação, executando o comando administrativo em uma máquina confiável com `DATABASE_URL` apontando para o banco hospedado:

   ```powershell
   npm run admin -- create SEU_USUARIO
   ```

### Preservar os dados locais

O SQLite original não é modificado pelo importador. Faça primeiro a migração SQL e mantenha o banco Supabase vazio. Depois:

```powershell
Copy-Item .env.example .env
# Edite .env e substitua DATABASE_URL pela URL privada do Transaction pooler
npm run db:import:sqlite
```

O comando importa usuários e hashes de senha, sessões, progresso, notas, metas, resultados, revisões, atividade e auditoria. Ele cancela sem gravar se alguma tabela de destino já tiver dados, e usa por padrão `data/vantis.db`. Para outro arquivo, use `npm run db:import:sqlite -- "C:\caminho\vantis.db"`. Não compartilhe nem versiona `.env`; ele já está ignorado pelo Git. Crie o administrador após importar.

O banco SQLite de localização (`data/geo.db`) não é migrado. Como a Vercel não mantém esse arquivo nem executa o atualizador persistente, a localização aproximada por cidade ficará indisponível no deploy; o site ainda mascara o IP e mantém o restante do histórico.

## Estrutura

```
server/
  server.js     servidor HTTP, rotas da API e cabeçalhos de segurança
  auth.js       senhas, sessões e limitador de tentativas
  db.js         escolhe o adaptador conforme DATABASE_URL
  db-sqlite.js  banco SQLite local embutido no Node
  db-postgres.js adaptador PostgreSQL para as funções serverless
  import-sqlite.js importador de dados local para Supabase
  content.js    conteúdo das formações (só servidor)
  content-pentest.js  formação de segurança ofensiva / pentest
  quizzes.js    perguntas e gabaritos dos quizzes
  simulator.js  cenários fictícios do simulador
  extras.js     rotas de busca, notas, metas, revisão, quizzes, simulador e resumos
  activity.js   sessões, histórico de entradas e sinais de compartilhamento
  geo.js        localização por IP (offline) e atualização automática
  geo-worker.js download/importação da base de localização em segundo plano
  device.js     "Chrome no Windows", "Safari no iPhone"…
  admin-cli.js  comandos de administração
public/
  index.html, app.js, styles.css, vantis.webp
data/           banco de dados (criado ao rodar; não versionar)
supabase/migrations/ esquema PostgreSQL inicial
api/            ponto de entrada serverless da Vercel
```

## Adicionar conteúdo

Edite `server/content.js`. Cada módulo tem `id`, `number`, `title`, `lead` e uma lista de `blocks`
(`p`, `h`, `list`, `olist`, `dl`, `table`, `callout`, `code`, `case`, `exercises`, `recs`, `steps`). Reinicie o servidor.
