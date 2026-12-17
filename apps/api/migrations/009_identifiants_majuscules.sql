-- Identifiants : majuscules acceptées et conservées telles que saisies.
-- « Sami » et « sami » restent le même compte : un seul des deux peut exister, et la connexion accepte les deux écritures.
ALTER TABLE users DROP CONSTRAINT users_username_check;
ALTER TABLE users ADD CONSTRAINT users_username_check CHECK (username ~ '^[A-Za-z0-9._-]{3,32}$');
CREATE UNIQUE INDEX users_username_lower ON users (lower(username));
