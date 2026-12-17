-- Jar'Monie Caisse — 002
-- 1. Sessions de connexion côté serveur (déconnexion réelle, révocation par un administrateur).
-- 2. Gestion de caisse : ouverture avec fond, entrées / sorties d'espèces, clôture avec comptage (rapport Z).
-- 3. Catégories enrichies : teinte de la charte, activation, date de création.
-- Migration additive : aucune donnée existante n'est supprimée ni modifiée (hors teintes par défaut des catégories).

-- ---------- 1. Sessions de connexion ----------
CREATE TABLE auth_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station      text CHECK (length(station) <= 80),
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ended_at     timestamptz,
  end_reason   text CHECK (end_reason IN ('deconnexion', 'revoquee', 'compte_modifie')),
  CONSTRAINT auth_sessions_end_consistent CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id, created_at DESC);
CREATE INDEX auth_sessions_open_idx ON auth_sessions (expires_at) WHERE ended_at IS NULL;

-- ---------- 2. Caisse ----------
CREATE TABLE cash_sessions (
  id                     serial PRIMARY KEY,
  opened_by              integer NOT NULL REFERENCES users(id),
  opened_at              timestamptz NOT NULL DEFAULT now(),
  opening_float_millimes bigint NOT NULL CHECK (opening_float_millimes >= 0),
  closed_by              integer REFERENCES users(id),
  closed_at              timestamptz,
  expected_cash_millimes bigint,
  counted_cash_millimes  bigint CHECK (counted_cash_millimes >= 0),
  note                   text CHECK (length(note) <= 300),
  CONSTRAINT cash_sessions_close_consistent CHECK (
    (closed_at IS NULL AND closed_by IS NULL AND expected_cash_millimes IS NULL AND counted_cash_millimes IS NULL)
    OR (closed_at IS NOT NULL AND closed_by IS NOT NULL AND expected_cash_millimes IS NOT NULL AND counted_cash_millimes IS NOT NULL)
  )
);
-- Un seul tiroir-caisse : au plus une session ouverte à la fois.
CREATE UNIQUE INDEX cash_sessions_single_open ON cash_sessions ((true)) WHERE closed_at IS NULL;
CREATE INDEX cash_sessions_opened_idx ON cash_sessions (opened_at DESC);

CREATE TABLE cash_movements (
  id              bigserial PRIMARY KEY,
  cash_session_id integer NOT NULL REFERENCES cash_sessions(id),
  kind            text NOT NULL CHECK (kind IN ('entree', 'sortie')),
  amount_millimes bigint NOT NULL CHECK (amount_millimes > 0),
  reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 120),
  user_id         integer NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cash_movements_session_idx ON cash_movements (cash_session_id, created_at);
CREATE INDEX cash_movements_created_idx ON cash_movements (created_at);

-- Les ventes antérieures à cette migration restent sans session (NULL).
ALTER TABLE sales ADD COLUMN cash_session_id integer REFERENCES cash_sessions(id);
CREATE INDEX sales_cash_session_idx ON sales (cash_session_id);

-- ---------- 3. Catégories ----------
ALTER TABLE categories
  ADD COLUMN color      text NOT NULL DEFAULT 'olive' CHECK (color IN ('olive', 'gold', 'sage', 'sand', 'ink')),
  ADD COLUMN active     boolean NOT NULL DEFAULT true,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

UPDATE categories SET color = CASE name
  WHEN 'Piments' THEN 'gold'
  WHEN 'Eaux florales' THEN 'sage'
  WHEN 'Huiles d''olive' THEN 'olive'
  WHEN 'Bsissa & Zrir' THEN 'sand'
  WHEN 'Harissa' THEN 'ink'
  WHEN 'Céréales & Granola' THEN 'gold'
  WHEN 'Mélanges & infusions' THEN 'sage'
  WHEN 'Chocolat' THEN 'ink'
  WHEN 'Conserves' THEN 'olive'
  WHEN 'Confitures' THEN 'sand'
  ELSE color END;
