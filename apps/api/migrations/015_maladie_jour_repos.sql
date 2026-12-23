-- Jar'Monie Caisse — 015
-- Une journée peut être marquée « Maladie » depuis la fiche de paie (en plus de Présent, Absent, Congé, Repos).
-- Le coefficient du travail un jour de repos (× 1,5 par défaut) vit dans les réglages de paie (JSON) : rien à migrer.
-- Migration additive : aucune donnée existante n'est modifiée.

ALTER TABLE attendance_days DROP CONSTRAINT attendance_days_status_check;
ALTER TABLE attendance_days ADD CONSTRAINT attendance_days_status_check
  CHECK (status IN ('travaillee', 'absence', 'conge', 'maladie', 'repos'));
