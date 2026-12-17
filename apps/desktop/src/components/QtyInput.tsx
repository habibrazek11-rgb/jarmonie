import { useEffect, useState } from 'react';
import { parseQty, qtyInput, UNIT_LABELS, UNITS } from '@jarmonie/shared';

interface Props {
  value: number | null;
  /** Unité affichée dans le champ ; null : à la pièce. */
  unit: string | null;
  onChange: (v: number | null) => void;
  /** L'unité est déjà affichée à côté du champ. */
  hideUnit?: boolean;
  placeholder?: string;
  'aria-label'?: string;
  'data-autofocus'?: boolean;
  onEnter?: () => void;
}

/** Saisie d'une quantité de stock dans l'unité du produit (décimales en kg et L seulement). */
export function QtyInput({ value, unit, onChange, onEnter, hideUnit, ...rest }: Props) {
  const [text, setText] = useState(value === null ? '' : qtyInput(value, unit));
  useEffect(() => {
    if (parseQty(text, unit) !== value) setText(value === null ? '' : qtyInput(value, unit));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, unit]);
  return (
    <div className="qty-wrap">
      <input {...rest} className="input num" inputMode="decimal" autoComplete="off" value={text}
        aria-invalid={(text.trim() !== '' && parseQty(text, unit) === null) || undefined}
        onChange={(e) => { setText(e.target.value); onChange(parseQty(e.target.value, unit)); }}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }} />
      {unit && !hideUnit && <span className="suffix">{unit}</span>}
    </div>
  );
}

/** Choix d'une unité : à la pièce, poids, volume, ou nom libre (sachet, portion…). Chaîne vide : nom libre pas encore écrit. */
export function UnitSelect({ value, onChange }: { value: string | null; onChange: (u: string | null) => void }) {
  const known = value === null || (UNITS as readonly string[]).includes(value);
  return (
    <div className="unit-select">
      <select className="select" aria-label="Unité de stock" value={value === null ? 'piece' : known ? value : 'other'}
        onChange={(e) => onChange(e.target.value === 'piece' ? null : e.target.value === 'other' ? '' : e.target.value)}>
        <option value="piece">À la pièce</option>
        {UNITS.map((u) => <option key={u} value={u}>{UNIT_LABELS[u]}</option>)}
        <option value="other">Autre…</option>
      </select>
      {!known && <input className="input" value={value!} maxLength={12} placeholder="sachet, portion…" aria-label="Nom de l’unité" autoFocus onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}
