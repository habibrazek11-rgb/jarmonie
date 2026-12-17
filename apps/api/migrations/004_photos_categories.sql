-- Jar'Monie Caisse — 004 : photos de catégories (UploadThing).
-- Migration additive : colonnes facultatives, aucune donnée existante n'est modifiée.

ALTER TABLE categories ADD COLUMN image_url text;
ALTER TABLE categories ADD COLUMN image_key text;

-- Un téléversement est associé soit à un produit, soit à une catégorie.
ALTER TABLE photo_uploads ADD COLUMN category_id integer REFERENCES categories(id) ON DELETE SET NULL;
