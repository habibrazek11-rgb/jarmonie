-- Jar'Monie Caisse — 016
-- Les journées marquées Absent, Congé ou Malade depuis la fiche de paie apparaissent désormais aussi dans l'onglet Congés.
-- Les marques déjà enregistrées sur un jour travaillé (réglages de paie, du lundi au samedi par défaut)
-- et qui ne sont dans aucune période de congé deviennent une période d'un jour. Rien n'est supprimé.

WITH work_days AS (
  SELECT d::int AS d FROM settings s, jsonb_array_elements_text(s.value -> 'workDays') d WHERE s.key = 'payroll'
  UNION ALL
  SELECT d FROM generate_series(1, 6) d
  WHERE NOT EXISTS (SELECT 1 FROM settings s WHERE s.key = 'payroll' AND jsonb_typeof(s.value -> 'workDays') = 'array')
)
INSERT INTO leaves (employee_id, kind, from_day, to_day, note, user_id, created_at)
SELECT a.employee_id, a.status, a.day, a.day, left(a.reason, 200), a.user_id, a.updated_at
FROM attendance_days a
WHERE a.status IN ('conge', 'maladie', 'absence')
  AND extract(isodow FROM a.day)::int IN (SELECT d FROM work_days)
  AND NOT EXISTS (SELECT 1 FROM leaves l WHERE l.employee_id = a.employee_id AND a.day BETWEEN l.from_day AND l.to_day);
