-- Jar'Monie Caisse — 011
-- Envoi automatique des messages du Club (WhatsApp, SMS, email).
--   envoi : message confié au service d'envoi, réponse pas encore reçue (jamais renvoyé sans une décision du responsable).
--   echec : refusé par le service d'envoi, peut être renvoyé.
-- Migration additive : les messages existants gardent leur état.
ALTER TABLE club_messages DROP CONSTRAINT club_messages_status_check;
ALTER TABLE club_messages ADD CONSTRAINT club_messages_status_check
  CHECK (status IN ('prevu', 'envoi', 'envoye', 'echec', 'ignore', 'desinscrit'));
-- Raison lisible du dernier échec.
ALTER TABLE club_messages ADD COLUMN error text CHECK (length(error) <= 300);
