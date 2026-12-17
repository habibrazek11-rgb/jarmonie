-- Jar'Monie Caisse — 007
-- Fiche employé rattachée à un compte de l'application (facultatif, une seule fiche par compte).
-- Migration additive : les fiches existantes restent sans compte.

ALTER TABLE employees ADD COLUMN user_id integer REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX employees_user_key ON employees (user_id);
