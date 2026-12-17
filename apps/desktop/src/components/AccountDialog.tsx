import { useEffect, useState } from 'react';
import { ROLE_LABELS, type AccountProfile, type User } from '@jarmonie/shared';
import { useSession } from '../session';
import { call, errorMessage } from '../lib/api';
import { Icon } from './Icon';
import { PasswordInput } from './PasswordInput';
import { Modal } from './Modal';
import { useToast } from './Toasts';

const day = (iso: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', dateStyle: 'long' }).format(new Date(iso));

/** « Mon profil » : compte connecté et activité ; nom affiché et mot de passe pour un administrateur. */
export function AccountDialog({ onClose, onUpdated }: { onClose: () => void; onUpdated: (u: User) => void }) {
  const s = useSession();
  const toast = useToast();
  /** Nom et mots de passe : réservés à l'administrateur (contrôlé aussi par le serveur). */
  const isAdmin = s.can('users.manage');
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [displayName, setDisplayName] = useState(s.user.displayName);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    call<{ profile: AccountProfile }>('GET', '/auth/profile').then((r) => { if (alive) setProfile(r.profile); }, (e) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, []);

  const renamed = displayName.trim() !== s.user.displayName;
  const changing = !!(current || next || again);
  const save = async () => {
    setError('');
    if (!displayName.trim()) return setError('Le nom affiché est obligatoire.');
    if (changing) {
      if (!current) return setError('Saisissez votre mot de passe actuel.');
      if (next.length < 6) return setError('Nouveau mot de passe : 6 caractères minimum.');
      if (next !== again) return setError('Les deux nouveaux mots de passe sont différents.');
    }
    if (!renamed && !changing) return onClose();
    setBusy(true);
    try {
      const r = await call<{ user: User }>('PUT', '/auth/profile', {
        ...(renamed ? { displayName: displayName.trim() } : {}),
        ...(changing ? { currentPassword: current, newPassword: next } : {}),
      });
      onUpdated(r.user);
      toast('success', changing ? 'Profil enregistré. Vos sessions sur les autres postes sont fermées.' : 'Profil enregistré.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const initials = s.user.displayName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <Modal title="Mon profil" onClose={onClose} locked={busy}
      footer={!isAdmin ? <button className="btn" onClick={onClose}>Fermer</button> : <>
        <button className="btn" disabled={busy} onClick={onClose}>Annuler</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
      </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="account-head">
          <span className={`avatar${s.user.role === 'admin' ? ' admin' : ''}`}>{initials}</span>
          <div>
            <strong>{s.user.displayName}</strong>
            <span className="cell-sub">{ROLE_LABELS[s.user.role]} · {s.user.username}{profile ? ` · compte créé le ${day(profile.createdAt)}` : ''}</span>
          </div>
        </div>
        <dl className="profile-kpis three">
          <div><dt>Ventes aujourd’hui</dt><dd className="num">{profile?.salesToday ?? '—'}</dd></div>
          <div><dt>Ventes au total</dt><dd className="num">{profile?.salesCount ?? '—'}</dd></div>
          <div><dt>Sessions ouvertes</dt><dd className="num">{profile?.openSessions ?? '—'}</dd></div>
        </dl>
        <label className="field"><span>Nom affiché</span>
          <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} disabled={!isAdmin} />
          <span className="field-hint">{isAdmin ? 'Imprimé sur les tickets comme nom du caissier.' : 'Imprimé sur les tickets : seul un administrateur peut modifier le nom et le mot de passe.'}</span>
        </label>
        {isAdmin && <>
          <h3 className="profile-title" style={{ margin: 0 }}>Changer le mot de passe</h3>
          <label className="field"><span>Mot de passe actuel</span>
            <PasswordInput value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </label>
          <div className="grid-2">
            <label className="field"><span>Nouveau mot de passe</span>
              <PasswordInput value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
              <span className="field-hint">6 caractères minimum</span>
            </label>
            <label className="field"><span>Confirmer le nouveau</span>
              <PasswordInput value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
            </label>
          </div>
        </>}
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        <button hidden />
      </form>
    </Modal>
  );
}
