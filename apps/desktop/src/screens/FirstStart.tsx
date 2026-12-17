import { useState } from 'react';
import { Logotype } from '../components/Brand';
import { Icon } from '../components/Icon';
import { PasswordInput } from '../components/PasswordInput';

/** Premier démarrage de la version autonome : compte du propriétaire, ou reprise d'une sauvegarde. */
export function FirstStart({ onReady }: { onReady: () => void }) {
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = async () => {
    setError('');
    if (password !== again) return setError('Les deux mots de passe sont différents.');
    setBusy(true);
    const r = await window.jarmonie.local.createOwner({ displayName, username, password });
    setBusy(false);
    if (r.ok) onReady(); else setError(r.error);
  };
  const restore = async () => {
    setError('');
    setBusy(true);
    const r = await window.jarmonie.local.restore();
    setBusy(false);
    if (r.ok) onReady(); else if (!r.canceled) setError(r.error);
  };

  return (
    <div className="login first">
      <div className="login-card">
        <Logotype className="login-logo" />
        <form className="login-box" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <h1>Bienvenue — Compte du propriétaire</h1>
          <label className="field"><span>Votre nom</span>
            <input className="input" name="displayName" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} autoFocus />
            <span className="field-hint">Imprimé sur les tickets.</span>
          </label>
          <label className="field"><span>Identifiant</span>
            <input className="input" name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" spellCheck={false} />
          </label>
          <div className="grid-2">
            <label className="field"><span>Mot de passe</span>
              <PasswordInput name="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <label className="field"><span>Confirmer</span>
              <PasswordInput name="again" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
            </label>
          </div>
          <div className="notice warning"><Icon name="alert" />Notez ce mot de passe : il ne peut pas être retrouvé.</div>
          {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !displayName.trim() || !username || !password || !again}>
            {busy ? 'Un instant…' : 'Créer le compte'}
          </button>
          <button type="button" className="btn btn-block" disabled={busy} onClick={() => void restore()}><Icon name="refresh" size={18} />Reprendre une sauvegarde</button>
        </form>
      </div>
    </div>
  );
}
