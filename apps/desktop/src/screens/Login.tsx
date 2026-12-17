import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoginStart, User } from '@jarmonie/shared';
import type { SessionInfo } from '../env';
import { JarMark, Logotype } from '../components/Brand';
import { Icon } from '../components/Icon';
import { PasswordInput } from '../components/PasswordInput';

export function LoginScreen({ local, onLogin, onEditServer, onStartOver }: { local: boolean; onStartOver: () => void; onLogin: (u: User, s: SessionInfo, start: LoginStart | null) => void; onEditServer: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ msg: string; network: boolean } | null>(null);

  // Aucune vente encore : un compte créé lors d'un essai ou un mot de passe oublié ne bloque pas la première utilisation.
  const [canStartOver, setCanStartOver] = useState(false);
  useEffect(() => { if (local) void window.jarmonie.local.canStartOver().then(setCanStartOver, () => undefined); }, [local]);
  const startOver = async () => {
    setBusy(true);
    setError(null);
    const r = await window.jarmonie.local.startOver();
    setBusy(false);
    if (r.ok) onStartOver(); else if (!r.canceled) setError({ msg: r.error, network: false });
  };

  // Réveille la base pendant la saisie : « Se connecter » n'attend plus l'ouverture des connexions.
  // Un hébergement gratuit s'endort sans visite et met jusqu'à une minute à répondre : on l'attend, en le disant.
  const warmed = useRef(0);
  const waking = useRef<Promise<void> | null>(null);
  const [slow, setSlow] = useState(false);
  const warm = useCallback(() => {
    if (waking.current) return waking.current;
    if (Date.now() - warmed.current < 30_000) return Promise.resolve();
    waking.current = (async () => {
      const t = setTimeout(() => setSlow(true), 3_000);
      const limit = Date.now() + 120_000;
      try {
        while (Date.now() < limit) {
          const r = await window.jarmonie.api.request('GET', '/health?warm=1');
          if (r.ok) { warmed.current = Date.now(); return; }
          // Pas de réseau ou mauvaise adresse : inutile d'attendre, la connexion affichera l'erreur.
          if (r.error.code !== 'TIMEOUT' && !(r.status && r.status >= 502 && r.status <= 504)) return;
          if (r.status) await new Promise((x) => setTimeout(x, 3_000));
        }
      } finally {
        clearTimeout(t);
        setSlow(false);
        waking.current = null;
      }
    })();
    return waking.current;
  }, []);
  useEffect(() => {
    const onFocus = () => void warm();
    onFocus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [warm]);

  const submit = async () => {
    if (!username || !password) return;
    setBusy(true);
    setError(null);
    if (waking.current) await waking.current;
    const r = await window.jarmonie.auth.login(username.trim(), password);
    setBusy(false);
    if (r.ok) onLogin(r.data.user, r.data.session, r.data.start);
    else {
      setError({ msg: r.error.message, network: r.kind === 'network' });
      setPassword('');
    }
  };

  return (
    <div className="login">
      <div className="login-card">
        <JarMark className="login-mark" label="" />
        <Logotype className="login-logo" />
        <div className="login-divider" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 1l2 7-2 7-2-7z M1 8l7-2 7 2-7 2z" fill="currentColor" /></svg>
        </div>
        <form className="login-box" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <h1>Caisse — Ouverture de session</h1>
          <label className="field">
            <span>Identifiant</span>
            <input className="input" value={username} onChange={(e) => { void warm(); setUsername(e.target.value); }} autoFocus autoComplete="username" spellCheck={false} />
          </label>
          <label className="field">
            <span>Mot de passe</span>
            <PasswordInput value={password} onChange={(e) => { void warm(); setPassword(e.target.value); }} autoComplete="current-password" />
          </label>
          {slow && !local && <div className="notice info" role="status"><Icon name="refresh" />Connexion au serveur en cours… La première ouverture de la journée peut prendre une minute.</div>}
          {error && (
            <div className="notice danger" role="alert">
              <Icon name={error.network ? 'wifiOff' : 'alert'} />
              <div><strong>{error.network ? (local ? 'La caisse ne répond pas' : 'Serveur injoignable') : 'Connexion refusée'}</strong>{error.network && local ? 'Fermez puis rouvrez l’application.' : error.msg}
                {/* Seul moyen de corriger une adresse erronée avant connexion : affiché uniquement en cas de panne. */}
                {error.network && !local && <button type="button" className="link" onClick={onEditServer}>Changer de serveur</button>}
              </div>
            </div>
          )}
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !username || !password}>
            {busy ? 'Un instant…' : 'Se connecter'}
          </button>
          {canStartOver && (
            <button type="button" className="btn btn-block" disabled={busy} onClick={() => void startOver()}><Icon name="user" size={18} />Première utilisation : créer l’administrateur</button>
          )}
        </form>
      </div>
    </div>
  );
}
