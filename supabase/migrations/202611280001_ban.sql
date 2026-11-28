-- Banimento de contas. Aditiva e idempotente (segura de rodar mais de uma vez).
-- banned: quando 1, a conta não entra e não aparece nas listas comuns.
-- reg_ip_hash: HMAC do IP usado no cadastro (nunca o IP cru), para recusar novas
-- solicitações feitas da mesma origem, mesmo com outro nome de usuário.
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reg_ip_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_users_banned_ip ON users(reg_ip_hash) WHERE banned = 1;
