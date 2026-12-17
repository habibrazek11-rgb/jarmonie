-- Jar'Monie Caisse — 006
-- 1. Une catégorie peut avoir son propre stock, dans son unité (NULL : stock non suivi).
-- 2. Un produit peut appartenir à plusieurs catégories et consommer une quantité de chacune à chaque vente.
-- Migration additive : stocks existants inchangés ; aucune catégorie n'est suivie tant qu'un stock n'est pas saisi.

ALTER TABLE categories
  ADD COLUMN stock               integer CHECK (stock >= 0),
  ADD COLUMN low_stock_threshold integer NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0);

-- products.category_id reste la catégorie principale (teinte, revenus) : la première de la liste.
CREATE TABLE product_categories (
  product_id  integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  category_id integer NOT NULL REFERENCES categories(id),
  -- Quantité retirée du stock de la catégorie par article vendu (grammes pour g et kg, millilitres pour ml et L). 0 : rien.
  quantity    integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  position    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, category_id)
);
CREATE INDEX product_categories_category_idx ON product_categories (category_id);
INSERT INTO product_categories (product_id, category_id) SELECT id, category_id FROM products WHERE category_id IS NOT NULL;

-- Un mouvement concerne soit un produit, soit une catégorie.
ALTER TABLE stock_movements
  ALTER COLUMN product_id DROP NOT NULL,
  ADD COLUMN category_id integer REFERENCES categories(id),
  ADD CONSTRAINT stock_movements_target CHECK (num_nonnulls(product_id, category_id) = 1);
CREATE INDEX stock_movements_category_idx ON stock_movements (category_id, created_at DESC) WHERE category_id IS NOT NULL;
