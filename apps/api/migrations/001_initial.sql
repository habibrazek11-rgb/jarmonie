-- Jar'Monie Caisse — schéma initial
-- Montants en millimes entiers (bigint). 1 TND = 1000 millimes.

CREATE TABLE users (
  id            serial PRIMARY KEY,
  username      text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9._-]{3,32}$'),
  display_name  text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin', 'caissier')),
  active        boolean NOT NULL DEFAULT true,
  token_version integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id         serial PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id                  serial PRIMARY KEY,
  sku                 text NOT NULL UNIQUE,
  barcode             text UNIQUE,
  name                text NOT NULL,
  variant             text,
  category_id         integer REFERENCES categories(id) ON DELETE SET NULL,
  price_millimes      bigint NOT NULL DEFAULT 0 CHECK (price_millimes >= 0),
  stock               integer NOT NULL DEFAULT 0,
  track_stock         boolean NOT NULL DEFAULT true,
  low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  image_url           text,
  active              boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- Garde-fou ultime : même en cas de bug applicatif, le stock suivi ne peut pas devenir négatif.
  CONSTRAINT products_stock_non_negative CHECK (NOT track_stock OR stock >= 0)
);
CREATE INDEX products_category_idx ON products (category_id);
CREATE INDEX products_name_idx ON products (lower(name));

CREATE TABLE sales (
  id                     bigserial PRIMARY KEY,
  ticket_number          text NOT NULL UNIQUE,
  idempotency_key        uuid NOT NULL UNIQUE,
  request_hash           text NOT NULL,
  cashier_id             integer NOT NULL REFERENCES users(id),
  subtotal_millimes      bigint NOT NULL CHECK (subtotal_millimes >= 0),
  discount_millimes      bigint NOT NULL DEFAULT 0,
  discount_label         text,
  total_millimes         bigint NOT NULL,
  payment_method         text NOT NULL CHECK (payment_method IN ('especes', 'carte')),
  cash_received_millimes bigint,
  change_millimes        bigint,
  card_reference         text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_discount_range CHECK (discount_millimes BETWEEN 0 AND subtotal_millimes),
  CONSTRAINT sales_total_consistent CHECK (total_millimes = subtotal_millimes - discount_millimes),
  CONSTRAINT sales_cash_consistent CHECK (
    payment_method <> 'especes'
    OR (cash_received_millimes >= total_millimes AND change_millimes = cash_received_millimes - total_millimes)
  )
);
CREATE INDEX sales_created_at_idx ON sales (created_at DESC);

CREATE TABLE sale_lines (
  id                  bigserial PRIMARY KEY,
  sale_id             bigint NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  product_id          integer NOT NULL REFERENCES products(id),
  sku                 text NOT NULL,
  name                text NOT NULL,
  variant             text,
  unit_price_millimes bigint NOT NULL CHECK (unit_price_millimes >= 0),
  quantity            integer NOT NULL CHECK (quantity > 0),
  line_total_millimes bigint NOT NULL,
  CONSTRAINT sale_lines_total_consistent CHECK (line_total_millimes = unit_price_millimes * quantity)
);
CREATE INDEX sale_lines_sale_idx ON sale_lines (sale_id);

CREATE TABLE stock_movements (
  id          bigserial PRIMARY KEY,
  product_id  integer NOT NULL REFERENCES products(id),
  delta       integer NOT NULL CHECK (delta <> 0),
  stock_after integer NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('vente', 'reapprovisionnement', 'ajustement', 'inventaire')),
  sale_id     bigint REFERENCES sales(id),
  user_id     integer REFERENCES users(id),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_product_idx ON stock_movements (product_id, created_at DESC);

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO settings (key, value) VALUES
  ('shop', '{"shopName":"Jar''Monie","addressLines":["Tunisie"],"phone":"","taxId":"","ticketFooter":"Merci de votre visite — L''harmonie du goût préservée","cashierMaxDiscountPercent":10}');
