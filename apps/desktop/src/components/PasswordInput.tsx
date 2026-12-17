import { useState, type InputHTMLAttributes } from 'react';
import { Icon } from './Icon';

/** Mot de passe ou code, avec un bouton pour l'afficher ou le masquer. */
export function PasswordInput({ className = 'input', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  const label = shown ? 'Masquer' : 'Afficher';
  return (
    <div className="password-field">
      <input {...props} className={className} type={shown ? 'text' : 'password'} spellCheck={false} autoCapitalize="off" />
      {/* Le curseur reste dans le champ : on peut continuer à taper. */}
      <button type="button" className="password-eye" aria-pressed={shown} aria-label={label} title={label}
        onMouseDown={(e) => e.preventDefault()} onClick={() => setShown((v) => !v)}>
        <Icon name={shown ? 'eyeOff' : 'eye'} size={20} />
      </button>
    </div>
  );
}
