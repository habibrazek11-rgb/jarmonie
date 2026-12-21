-- Jar'Monie Caisse — 010
-- 1. Retours de vente : remboursement total ou partiel, déduit du cumul du client et de la caisse.
-- 2. Club Jar'Monie : fiches clients, accords par canal (avec trace), points, paliers et récompenses.
-- 3. Messages : campagnes programmées et anniversaires.
-- Migration additive : ventes, stocks et comptes existants restent inchangés.

-- ---------- 1. Clients ----------
CREATE TABLE customers (
  id               serial PRIMARY KEY,
  -- Format international (+216…). NULL uniquement pour une fiche effacée.
  phone            text UNIQUE CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  first_name       text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 60),
  email            text CHECK (length(email) <= 120),
  area             text CHECK (length(area) <= 80),
  -- Jour et mois seulement : l'année de naissance n'est jamais demandée.
  birth_day        smallint,
  birth_month      smallint,
  -- Uniquement pour une livraison.
  delivery_address text CHECK (length(delivery_address) <= 300),
  -- Canaux acceptés aujourd'hui ; l'historique des accords est dans customer_consents.
  channels         text[] NOT NULL DEFAULT '{}' CHECK (channels <@ ARRAY['whatsapp', 'sms', 'email']),
  created_by       integer REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- Fiche effacée à la demande du client : données personnelles supprimées, ventes conservées.
  erased_at        timestamptz,
  CONSTRAINT customers_phone_present CHECK ((phone IS NULL) = (erased_at IS NOT NULL)),
  CONSTRAINT customers_birthday CHECK (
    (birth_day IS NULL AND birth_month IS NULL)
    OR (birth_month BETWEEN 1 AND 12 AND birth_day BETWEEN 1 AND
        CASE WHEN birth_month = 2 THEN 29 WHEN birth_month IN (4, 6, 9, 11) THEN 30 ELSE 31 END)
  ),
  CONSTRAINT customers_email_consent CHECK (email IS NOT NULL OR NOT ('email' = ANY(channels)))
);
CREATE INDEX customers_birthday_idx ON customers (birth_month, birth_day) WHERE birth_month IS NOT NULL;

-- Trace de chaque accord et de chaque retrait : jamais modifiée.
CREATE TABLE customer_consents (
  id          bigserial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id),
  channel     text NOT NULL CHECK (channel IN ('whatsapp', 'sms', 'email')),
  granted     boolean NOT NULL,
  -- Phrase présentée au client, ou motif du retrait.
  wording     text NOT NULL CHECK (length(wording) <= 300),
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_consents_customer_idx ON customer_consents (customer_id, id);

-- ---------- 2. Ventes et retours ----------
ALTER TABLE sales
  ADD COLUMN customer_id       integer REFERENCES customers(id),
  -- Valeur des articles rendus, avant remise du ticket.
  ADD COLUMN returned_millimes bigint NOT NULL DEFAULT 0,
  ADD COLUMN refunded_millimes bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT sales_returned_range CHECK (returned_millimes BETWEEN 0 AND subtotal_millimes),
  ADD CONSTRAINT sales_refunded_range CHECK (refunded_millimes BETWEEN 0 AND total_millimes);
CREATE INDEX sales_customer_idx ON sales (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;

ALTER TABLE sale_lines
  ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT sale_lines_returned_range CHECK (returned_quantity BETWEEN 0 AND quantity);

CREATE TABLE sale_returns (
  id              bigserial PRIMARY KEY,
  return_number   text NOT NULL UNIQUE,
  idempotency_key uuid NOT NULL UNIQUE,
  request_hash    text NOT NULL,
  sale_id         bigint NOT NULL REFERENCES sales(id),
  cash_session_id integer NOT NULL REFERENCES cash_sessions(id),
  user_id         integer NOT NULL REFERENCES users(id),
  method          text NOT NULL CHECK (method IN ('especes', 'carte')),
  amount_millimes bigint NOT NULL CHECK (amount_millimes >= 0),
  restocked       boolean NOT NULL,
  reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 120),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sale_returns_sale_idx ON sale_returns (sale_id);
CREATE INDEX sale_returns_session_idx ON sale_returns (cash_session_id);
CREATE INDEX sale_returns_created_idx ON sale_returns (created_at);

CREATE TABLE sale_return_lines (
  id           bigserial PRIMARY KEY,
  return_id    bigint NOT NULL REFERENCES sale_returns(id),
  sale_line_id bigint NOT NULL REFERENCES sale_lines(id),
  quantity     integer NOT NULL CHECK (quantity > 0)
);
CREATE INDEX sale_return_lines_return_idx ON sale_return_lines (return_id);

ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check
  CHECK (reason IN ('vente', 'reapprovisionnement', 'ajustement', 'inventaire', 'fabrication', 'retour'));

-- ---------- 3. Points ----------
-- Comptés en millimes d'achats éligibles : 1 point = 1 DT net payé. Le solde est la somme des lignes.
CREATE TABLE club_points (
  id             bigserial PRIMARY KEY,
  customer_id    integer NOT NULL REFERENCES customers(id),
  kind           text NOT NULL CHECK (kind IN ('achat', 'remise', 'retour', 'annulation', 'ajustement')),
  delta_millimes bigint NOT NULL CHECK (delta_millimes <> 0),
  sale_id        bigint REFERENCES sales(id),
  return_id      bigint REFERENCES sale_returns(id),
  user_id        integer REFERENCES users(id) ON DELETE SET NULL,
  note           text CHECK (length(note) <= 200),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX club_points_customer_idx ON club_points (customer_id, id);
CREATE INDEX club_points_sale_idx ON club_points (sale_id) WHERE sale_id IS NOT NULL;

-- ---------- 4. Paliers et récompenses ----------
CREATE TABLE club_tiers (
  id                 serial PRIMARY KEY,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  threshold_millimes bigint NOT NULL CHECK (threshold_millimes > 0),
  days               integer NOT NULL CHECK (days BETWEEN 1 AND 730),
  -- false : une seule récompense par client. true : de nouveaux achats permettent de l'atteindre encore.
  repeatable         boolean NOT NULL DEFAULT false,
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO club_tiers (name, threshold_millimes, days) VALUES ('Palier 300 DT', 300000, 90);

CREATE TABLE club_rewards (
  id              serial PRIMARY KEY,
  customer_id     integer NOT NULL REFERENCES customers(id),
  tier_id         integer NOT NULL REFERENCES club_tiers(id),
  cycle           integer NOT NULL CHECK (cycle > 0),
  -- Règle au moment de l'atteinte : modifier le palier ensuite ne change pas l'historique.
  tier_name          text NOT NULL,
  threshold_millimes bigint NOT NULL,
  days               integer NOT NULL,
  -- Vente qui a fait atteindre le palier, et cumul net à ce moment.
  sale_id         bigint NOT NULL REFERENCES sales(id),
  net_millimes    bigint NOT NULL,
  reached_at      timestamptz NOT NULL DEFAULT now(),
  status          text NOT NULL DEFAULT 'signalee' CHECK (status IN ('signalee', 'validee', 'proposee', 'utilisee', 'annulee')),
  -- Avantage choisi par le responsable.
  kind            text CHECK (kind IN ('cadeau', 'montant', 'pourcentage')),
  label           text CHECK (length(label) BETWEEN 1 AND 80),
  value           bigint,
  decided_by      integer REFERENCES users(id) ON DELETE SET NULL,
  decided_at      timestamptz,
  proposed_by     integer REFERENCES users(id) ON DELETE SET NULL,
  proposed_at     timestamptz,
  used_by         integer REFERENCES users(id) ON DELETE SET NULL,
  used_at         timestamptz,
  used_sale_id    bigint REFERENCES sales(id),
  cancelled_by    integer REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at    timestamptz,
  cancel_reason   text CHECK (length(cancel_reason) <= 200),
  -- Annulée par un retour avant validation : le palier n'est plus atteint et pourra l'être de nouveau.
  auto_cancelled  boolean NOT NULL DEFAULT false,
  -- Un retour a fait repasser le cumul sous le palier après la validation : à vérifier.
  under_threshold boolean NOT NULL DEFAULT false,
  CONSTRAINT club_rewards_decided CHECK (status IN ('signalee', 'annulee') OR (kind IS NOT NULL AND label IS NOT NULL)),
  CONSTRAINT club_rewards_value CHECK (kind IS NULL OR (kind = 'cadeau' AND value IS NULL) OR (kind = 'montant' AND value > 0) OR (kind = 'pourcentage' AND value BETWEEN 1 AND 100))
);
-- Garde-fou ultime : jamais deux récompenses pour le même palier et le même cycle.
CREATE UNIQUE INDEX club_rewards_once ON club_rewards (customer_id, tier_id, cycle) WHERE NOT auto_cancelled;
CREATE INDEX club_rewards_status_idx ON club_rewards (status);
CREATE INDEX club_rewards_sale_idx ON club_rewards (sale_id);

-- ---------- 5. Messages ----------
CREATE TABLE campaigns (
  id           serial PRIMARY KEY,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  occasion     text NOT NULL CHECK (occasion IN ('nouveaute', 'offre', 'ramadan', 'aid', 'fin_annee', 'autre')),
  channels     text[] NOT NULL CHECK (cardinality(channels) > 0 AND channels <@ ARRAY['whatsapp', 'sms', 'email']),
  subject      text CHECK (length(subject) <= 120),
  body         text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  send_on      date NOT NULL,
  status       text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'validee', 'terminee', 'annulee')),
  created_by   integer REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  validated_by integer REFERENCES users(id) ON DELETE SET NULL,
  validated_at timestamptz
);

CREATE TABLE club_messages (
  id          bigserial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id),
  campaign_id integer REFERENCES campaigns(id) ON DELETE CASCADE,
  -- Anniversaire : un seul message par client et par an.
  birthday_year smallint,
  channel     text NOT NULL CHECK (channel IN ('whatsapp', 'sms', 'email')),
  status      text NOT NULL DEFAULT 'prevu' CHECK (status IN ('prevu', 'envoye', 'ignore', 'desinscrit')),
  -- Texte réellement envoyé.
  body        text,
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  sent_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT club_messages_source CHECK (num_nonnulls(campaign_id, birthday_year) = 1),
  UNIQUE (campaign_id, customer_id),
  UNIQUE (customer_id, birthday_year)
);
