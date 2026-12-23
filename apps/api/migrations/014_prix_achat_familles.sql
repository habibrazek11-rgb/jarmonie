-- Jar'Monie Caisse — 014
-- 1. Prix d'achat d'un produit et remise fournisseur : prix d'achat net, marge et prix de vente conseillé.
-- 2. Famille d'un produit (« Miel », « Épices »…) : regroupe les produits pour les retrouver en caisse.
-- 3. Réapprovisionnement : le prix d'achat net de la livraison est gardé dans l'historique du stock.
-- Migration additive : aucune donnée existante n'est modifiée ; prix d'achat et familles sont vides au départ.

ALTER TABLE products
  -- Prix d'achat d'un article avant remise ; NULL : pas encore saisi.
  ADD COLUMN purchase_price_millimes    bigint CHECK (purchase_price_millimes >= 0),
  -- Remise fournisseur sur un article, en millimes.
  ADD COLUMN purchase_discount_millimes bigint NOT NULL DEFAULT 0 CHECK (purchase_discount_millimes >= 0),
  ADD COLUMN family                     text CHECK (length(family) BETWEEN 1 AND 60),
  ADD CONSTRAINT products_purchase_discount_range CHECK (purchase_discount_millimes <= coalesce(purchase_price_millimes, 0));

CREATE INDEX products_family_idx ON products (lower(family)) WHERE family IS NOT NULL;

ALTER TABLE stock_movements
  ADD COLUMN unit_cost_millimes bigint CHECK (unit_cost_millimes >= 0);
