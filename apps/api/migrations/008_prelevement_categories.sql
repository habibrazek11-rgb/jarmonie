-- Jar'Monie Caisse — 008
-- Le stock des catégories baisse dès que des articles entrent en stock (création, réapprovisionnement), et non plus seulement à la vente.
-- Migration additive : aucun stock existant n'est modifié.

ALTER TABLE products
  -- true : catégories prélevées à l'entrée en stock. false : à chaque vente.
  ADD COLUMN draw_on_stock boolean NOT NULL DEFAULT true;
-- Produits déjà en stock et consommant une catégorie : rien n'a été prélevé, ils continuent à l'être à chaque vente.
UPDATE products p SET draw_on_stock = false
 WHERE p.track_stock AND p.stock > 0 AND EXISTS (SELECT 1 FROM product_categories pc WHERE pc.product_id = p.id AND pc.quantity > 0);

ALTER TABLE product_categories
  -- Quantité de la catégorie déjà prélevée pour les articles en stock : jamais retirée une seconde fois à la vente.
  ADD COLUMN drawn integer NOT NULL DEFAULT 0 CHECK (drawn >= 0);

ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check
  CHECK (reason IN ('vente', 'reapprovisionnement', 'ajustement', 'inventaire', 'fabrication'));
