import { useEffect, useId, useRef, useState } from 'react';
import { ROLE_LABELS, type HrAccount } from '@jarmonie/shared';
import { normalize } from '../lib/text';
import { Icon } from './Icon';

const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** Nom d'un employé : choisi dans la liste des comptes de l'application, ou écrit librement pour une personne sans compte. */
export function AccountPicker({ accounts, name, userId, employeeId, onChange }: {
  accounts: HrAccount[]; name: string; userId: number | null;
  /** Fiche en cours de modification : son propre compte reste choisissable. */
  employeeId?: number;
  onChange: (name: string, account: HrAccount | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = accounts.find((a) => a.id === userId);
  const taken = (a: HrAccount) => a.employeeId !== null && a.employeeId !== employeeId;
  // Compte déjà choisi : toute la liste reste visible pour en changer.
  const q = selected ? '' : normalize(name.trim());
  const list = accounts.filter((a) => normalize(`${a.displayName} ${a.username}`).includes(q));
  const free = list.filter((a) => !taken(a));

  useEffect(() => { listRef.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const pick = (a: HrAccount) => { onChange(a.displayName, a); setOpen(false); setActive(-1); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && free.length) {
      e.preventDefault();
      setOpen(true);
      setActive((n) => (n < 0 ? (e.key === 'ArrowDown' ? 0 : free.length - 1) : (n + (e.key === 'ArrowDown' ? 1 : -1) + free.length) % free.length));
    } else if (e.key === 'Enter' && open && free[active]) {
      e.preventDefault();
      pick(free[active]);
    }
  };

  return (
    <div className="field account-picker" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setActive(-1); } }}>
      <label htmlFor={`${listId}-input`}>Nom et prénom *</label>
      <div className="account-input">
        <input id={`${listId}-input`} ref={inputRef} className="input" name="name" value={name} maxLength={80} autoComplete="off" placeholder="Choisir un compte ou écrire un nom" data-autofocus
          role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={open && free[active] ? `${listId}-${free[active].id}` : undefined}
          onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={onKeyDown}
          onChange={(e) => { onChange(e.target.value, null); setOpen(true); setActive(-1); }} />
        <button type="button" className="account-toggle" tabIndex={-1} aria-label="Afficher les comptes" onMouseDown={(e) => { e.preventDefault(); inputRef.current?.focus(); setOpen((o) => !o); }}><Icon name="users" size={18} /></button>
      </div>
      {open && (
        <div className="account-list" id={listId} ref={listRef} role="listbox" aria-label="Comptes de l’application">
          {list.map((a) => {
            const i = free.indexOf(a);
            return (
              <button key={a.id} id={`${listId}-${a.id}`} type="button" role="option" tabIndex={-1} aria-selected={a.id === userId} disabled={i < 0} data-active={(i >= 0 && i === active) || undefined}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(a)}>
                <span className="avatar">{initials(a.displayName)}</span>
                <span className="account-who"><span className="cell-title">{a.displayName}</span><span className="cell-sub">{a.username} · {ROLE_LABELS[a.role]}</span></span>
                {i < 0 ? <span className="badge neutral">Déjà dans l’équipe</span> : a.id === userId && <Icon name="check" size={18} />}
              </button>
            );
          })}
          {!list.length && <div className="account-none">{accounts.length ? `Aucun compte pour « ${name.trim()} » : la fiche sera créée sans compte.` : 'Aucun compte : créez-les dans Utilisateurs, ou écrivez un nom.'}</div>}
        </div>
      )}
      {selected
        ? <span className="field-ok"><Icon name="check" size={14} />Relié au compte « {selected.username} »</span>
        : <span className="field-hint">{name.trim() ? 'Personne sans compte dans l’application.' : 'Comptes créés par l’administrateur.'}</span>}
    </div>
  );
}
