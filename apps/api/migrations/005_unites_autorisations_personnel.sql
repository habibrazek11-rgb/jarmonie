-- Jar'Monie Caisse — 005
-- 1. Unités : une catégorie propose une unité (g, kg, ml, L…), chaque produit indique ce que consomme un article vendu.
-- 2. Autorisations par utilisateur (NULL : celles de son rôle).
-- 3. Personnel : employés, pointage, congés et absences.
-- Migration additive : stocks, ventes et comptes existants restent inchangés (produits comptés à la pièce).

-- ---------- 1. Unités ----------
-- Quantités entières : kg en grammes et L en millilitres. NULL : à la pièce.
ALTER TABLE categories ADD COLUMN unit text CHECK (length(unit) BETWEEN 1 AND 12);
ALTER TABLE products
  ADD COLUMN unit          text CHECK (length(unit) BETWEEN 1 AND 12),
  ADD COLUMN unit_quantity integer NOT NULL DEFAULT 1 CHECK (unit_quantity > 0),
  ADD CONSTRAINT products_unit_consistent CHECK (unit IS NOT NULL OR unit_quantity = 1);
-- Unité au moment du mouvement : l'historique reste juste si l'unité du produit change.
ALTER TABLE stock_movements ADD COLUMN unit text;

-- ---------- 2. Autorisations ----------
ALTER TABLE users ADD COLUMN permissions text[];

-- ---------- 3. Personnel ----------
CREATE TABLE employees (
  id                serial PRIMARY KEY,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  position          text CHECK (length(position) <= 60),
  phone             text CHECK (length(phone) <= 40),
  hired_on          date,
  pay_type          text NOT NULL DEFAULT 'heure' CHECK (pay_type IN ('heure', 'mois')),
  pay_rate_millimes bigint CHECK (pay_rate_millimes >= 0),
  pin_hash          text,
  active            boolean NOT NULL DEFAULT true,
  note              text CHECK (length(note) <= 300),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE time_entries (
  id          bigserial PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees(id),
  clock_in    timestamptz NOT NULL,
  clock_out   timestamptz,
  -- Sortie jamais pointée : compte 0 heure tant qu'un responsable ne l'a pas corrigée.
  forgotten   boolean NOT NULL DEFAULT false,
  corrected   boolean NOT NULL DEFAULT false,
  note        text CHECK (length(note) <= 200),
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT time_entries_order CHECK (clock_out >= clock_in),
  CONSTRAINT time_entries_forgotten CHECK (NOT forgotten OR clock_out IS NULL)
);
CREATE UNIQUE INDEX time_entries_single_open ON time_entries (employee_id) WHERE clock_out IS NULL AND NOT forgotten;
CREATE INDEX time_entries_employee_idx ON time_entries (employee_id, clock_in DESC);

CREATE TABLE leaves (
  id          serial PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees(id),
  kind        text NOT NULL CHECK (kind IN ('conge', 'maladie', 'absence')),
  from_day    date NOT NULL,
  to_day      date NOT NULL,
  note        text CHECK (length(note) <= 200),
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leaves_order CHECK (to_day >= from_day)
);
CREATE INDEX leaves_employee_idx ON leaves (employee_id, from_day DESC);
