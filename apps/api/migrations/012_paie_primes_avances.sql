-- Jar'Monie Caisse — 012
-- Paie : primes et avances, qualification des journées (présence réelle) et historique des corrections de pointage.
-- Les paramètres de paie (taux horaire, coefficients, seuil hebdomadaire) sont rangés dans settings, clé 'payroll'.
-- Migration additive : aucun pointage, congé ni salaire existant n'est modifié.

-- Primes (augmentent le montant à verser) et avances (déjà remises, déduites de la période choisie).
-- Une opération n'est jamais effacée : annulée ou corrigée, elle reste visible avec sa raison.
CREATE TABLE pay_operations (
  id              serial PRIMARY KEY,
  employee_id     integer NOT NULL REFERENCES employees(id),
  kind            text NOT NULL CHECK (kind IN ('prime', 'avance')),
  amount_millimes bigint NOT NULL CHECK (amount_millimes > 0),
  op_day          date NOT NULL,
  -- Période de paie : premier jour du mois.
  period          date NOT NULL CHECK (extract(day FROM period) = 1),
  -- Motif (obligatoire pour une prime) ou note (facultative pour une avance).
  reason          text CHECK (length(reason) <= 200),
  user_id         integer REFERENCES users(id) ON DELETE SET NULL,
  -- Nom de l'administrateur au moment de la saisie : reste lisible si le compte est supprimé.
  user_name       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Correction : la nouvelle opération désigne celle qu'elle remplace (annulée au même moment).
  replaces_id     integer,
  voided_at       timestamptz,
  voided_by       text,
  void_reason     text CHECK (length(void_reason) <= 200),
  CONSTRAINT pay_operations_prime_reason CHECK (kind <> 'prime' OR reason IS NOT NULL),
  CONSTRAINT pay_operations_void CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX pay_operations_employee_idx ON pay_operations (employee_id, period);
CREATE UNIQUE INDEX pay_operations_replaced_once ON pay_operations (replaces_id) WHERE replaces_id IS NOT NULL;

-- Présence réelle d'une journée, qualifiée par l'administrateur. Le planning prévu (jours habituels, congés) reste à part.
CREATE TABLE attendance_days (
  employee_id integer NOT NULL REFERENCES employees(id),
  day         date NOT NULL,
  status      text NOT NULL CHECK (status IN ('travaillee', 'absence', 'conge', 'repos')),
  reason      text NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  user_name   text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, day)
);

-- Historique des corrections : pointage ajouté, modifié ou supprimé, journée qualifiée. Jamais modifié ensuite.
CREATE TABLE hr_corrections (
  id          bigserial PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees(id),
  day         date NOT NULL,
  action      text NOT NULL CHECK (action IN ('pointage_ajoute', 'pointage_modifie', 'pointage_supprime', 'journee_qualifiee', 'qualification_retiree')),
  before      jsonb,
  after       jsonb,
  reason      text CHECK (length(reason) <= 200),
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  user_name   text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hr_corrections_employee_idx ON hr_corrections (employee_id, day DESC, id DESC);
