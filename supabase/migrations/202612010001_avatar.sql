-- Foto de perfil opcional, guardada como data URL (imagem recortada/comprimida no navegador).
-- Aditiva e idempotente.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
