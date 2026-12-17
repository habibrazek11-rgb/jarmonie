import { forwardRef, useEffect, useState } from 'react';
import { formatAmount, parseTND, type Millimes } from '@jarmonie/shared';

interface Props {
  value: Millimes | null;
  onChange: (v: Millimes | null) => void;
  className?: string;
  id?: string;
  'aria-label'?: string;
  'data-autofocus'?: boolean;
  disabled?: boolean;
  onEnter?: () => void;
}

/** Saisie d'un montant en TND (virgule ou point, 3 décimales max), converti en millimes entiers. */
export const MoneyInput = forwardRef<HTMLInputElement, Props>(function MoneyInput({ value, onChange, onEnter, ...rest }, ref) {
  const [text, setText] = useState(value == null ? '' : formatAmount(value).replace(/ /g, ''));
  useEffect(() => {
    const parsed = parseTND(text);
    if (parsed !== value) setText(value == null ? '' : formatAmount(value).replace(/ /g, ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const invalid = text.trim() !== '' && parseTND(text) === null;
  return (
    <input
      ref={ref}
      {...rest}
      className={`input num ${rest.className ?? ''}`}
      inputMode="decimal"
      autoComplete="off"
      value={text}
      aria-invalid={invalid}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseTND(e.target.value));
      }}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }}
    />
  );
});
