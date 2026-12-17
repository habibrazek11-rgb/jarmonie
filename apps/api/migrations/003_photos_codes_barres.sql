-- Jar'Monie Caisse — 003 : photos produits (UploadThing) et contrôle des codes-barres.
-- Migration additive : aucune donnée existante n'est modifiée, sauf la normalisation des espaces
-- autour des codes-barres (les zéros initiaux sont conservés : la colonne reste en texte).

-- Codes-barres : texte sans espace ni caractère de contrôle. L'unicité existante (products_barcode_key)
-- empêche déjà deux articles d'avoir le même code.
UPDATE products SET barcode = NULLIF(btrim(barcode), '') WHERE barcode IS DISTINCT FROM NULLIF(btrim(barcode), '');
ALTER TABLE products ADD CONSTRAINT products_barcode_format CHECK (barcode IS NULL OR barcode ~ '^[!-~]{1,64}$');

-- Photo associée : URL publique et clé du fichier UploadThing (nécessaire pour le supprimer).
ALTER TABLE products ADD COLUMN image_key text;

-- Téléversements : chaque fichier envoyé est enregistré au nom de l'utilisateur autorisé qui l'a envoyé.
-- Un produit ne peut être associé qu'à un téléversement « uploaded » du même utilisateur, non expiré.
CREATE TABLE photo_uploads (
  id           uuid PRIMARY KEY,
  user_id      integer NOT NULL REFERENCES users(id),
  status       text NOT NULL CHECK (status IN ('uploading', 'uploaded', 'attached', 'failed', 'discarded')),
  mime         text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  file_key     text UNIQUE,
  url          text,
  product_id   integer REFERENCES products(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  attached_at  timestamptz
);
CREATE INDEX photo_uploads_pending ON photo_uploads (created_at) WHERE status IN ('uploading', 'uploaded');

-- File d'attente des fichiers à supprimer du stockage (photo remplacée, retirée ou abandonnée).
-- Vidée après la validation en base : une photo n'est jamais supprimée avant que la nouvelle soit enregistrée.
CREATE TABLE photo_deletions (
  file_key    text PRIMARY KEY,
  reason      text NOT NULL,
  queued_at   timestamptz NOT NULL DEFAULT now(),
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text
);
