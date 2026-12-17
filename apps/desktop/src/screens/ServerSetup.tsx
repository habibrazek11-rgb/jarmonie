import { useState } from 'react';
import type { LocalConfig } from '../env';
import { Logotype } from '../components/Brand';
import { Icon } from '../components/Icon';

export function ServerSetup({ config, onSaved, onCancel }: { config: LocalConfig; onSaved: (c: LocalConfig) => void; onCancel?: () => void }) {
  const [url, setUrl] = useState(config.apiUrl || 'https://');
  const [state, setState] = useState<{ kind: 'idle' | 'testing' | 'ok' | 'error'; msg?: string }>({ kind: 'idle' });

  const save = async () => {
    setState({ kind: 'testing' });
    try {
      const prev = config.apiUrl;
      const next = await window.jarmonie.config.set({ apiUrl: url });
      const r = await window.jarmonie.api.request('GET', '/health');
      if (!r.ok) {
        if (prev) await window.jarmonie.config.set({ apiUrl: prev });
        setState({ kind: 'error', msg: `Serveur injoignable : ${r.error.message}` });
        return;
      }
      setState({ kind: 'ok' });
      onSaved(next);
    } catch (e) {
      setState({ kind: 'error', msg: (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '') });
    }
  };

  return (
    <div className="login">
      <div className="login-card">
        <Logotype className="login-logo" />
        <form className="login-box" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <h1>Connexion au serveur de caisse</h1>
          <label className="field">
            <span>Adresse de l’API Jar’Monie</span>
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.exemple.tn" autoFocus spellCheck={false} />
            <span className="field-hint">HTTPS obligatoire. Les identifiants de base de données restent sur le serveur, jamais sur ce poste.</span>
          </label>
          {state.kind === 'error' && <div className="notice danger" role="alert"><Icon name="alert" />{state.msg}</div>}
          <div className="row end">
            {onCancel && <button type="button" className="btn" onClick={onCancel}>Annuler</button>}
            <button className="btn btn-primary" disabled={state.kind === 'testing'}>
              {state.kind === 'testing' ? 'Test de connexion…' : 'Tester et enregistrer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
