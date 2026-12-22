-- Jar'Monie Caisse — 013
-- Salaire payé : pour chaque employé et chaque mois, on note que le salaire a été versé (montant, date, moyen).
-- Ainsi on sait toujours si le salaire d'un mois est déjà payé. Le caissier voit l'état de son propre salaire.
-- Migration additive : aucune donnée existante n'est modifiée.

CREATE TABLE salary_payments (
  id              serial PRIMARY KEY,
  employee_id     integer NOT NULL REFERENCES employees(id),
  -- Mois payé : premier jour du mois.
  period          date NOT NULL CHECK (extract(day FROM period) = 1),
  amount_millimes bigint NOT NULL CHECK (amount_millimes > 0),
  paid_on         date NOT NULL,
  method          text NOT NULL CHECK (method IN ('especes', 'virement', 'cheque')),
  note            text CHECK (length(note) <= 200),
  user_id         integer REFERENCES users(id) ON DELETE SET NULL,
  -- Nom de l'administrateur au moment du paiement : reste lisible si le compte est supprimé.
  user_name       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Un paiement n'est jamais effacé : annulé, il reste visible avec sa raison.
  voided_at       timestamptz,
  voided_by       text,
  void_reason     text CHECK (length(void_reason) <= 200),
  CONSTRAINT salary_payments_void CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
-- Un seul paiement en vigueur par employé et par mois.
CREATE UNIQUE INDEX salary_payments_one_per_month ON salary_payments (employee_id, period) WHERE voided_at IS NULL;
