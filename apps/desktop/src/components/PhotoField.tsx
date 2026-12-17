import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { Photo } from './Photo';
import { call, errorMessage } from '../lib/api';
import { checkPhoto, previewOf, uploadPhoto } from '../lib/photos';

/** Choix transmis à l'enregistrement de la fiche : rien, nouvelle photo confirmée, ou retrait. */
export type PhotoChange = { kind: 'keep' } | { kind: 'new'; uploadId: string } | { kind: 'remove' };

type State =
  | { s: 'idle' }
  | { s: 'uploading'; preview: string; ratio: number; name: string }
  | { s: 'ready'; preview: string; uploadId: string; name: string }
  | { s: 'error'; preview?: string; message: string; file?: File }
  | { s: 'removed' };

let statusCache: Promise<{ enabled: boolean }> | null = null;
const photoStatus = () => (statusCache ??= call<{ enabled: boolean }>('GET', '/photos/status').catch((e) => { statusCache = null; throw e; }));

/**
 * Photo d'un produit ou d'une catégorie : sélection, aperçu, progression, remplacement, retrait, erreurs.
 * La photo actuelle reste en place tant que la fiche n'est pas enregistrée (le serveur ne la supprime qu'après).
 */
export function PhotoField({ label = 'Photo du produit', current, onChange, onBusy }: { label?: string; current: string | null; onChange: (c: PhotoChange) => void; onBusy: (busy: boolean) => void }) {
  const [state, setState] = useState<State>({ s: 'idle' });
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  // Remis à true au montage : StrictMode démonte puis remonte le composant en développement.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { photoStatus().then((r) => alive.current && setEnabled(r.enabled), () => alive.current && setEnabled(false)); }, []);

  const busy = state.s === 'uploading';
  useEffect(() => { onBusy(busy); }, [busy, onBusy]);

  const send = async (file: File) => {
    const bad = checkPhoto(file);
    if (bad) { setState({ s: 'error', message: bad }); onChange({ kind: 'keep' }); return; }
    let preview = '';
    try { preview = await previewOf(file); } catch { /* aperçu facultatif */ }
    setState({ s: 'uploading', preview, ratio: 0, name: file.name });
    try {
      const r = await uploadPhoto(file, (ratio) => alive.current && setState((st) => (st.s === 'uploading' ? { ...st, ratio } : st)));
      if (!alive.current) return;
      setState({ s: 'ready', preview: preview || r.url, uploadId: r.uploadId, name: file.name });
      onChange({ kind: 'new', uploadId: r.uploadId });
    } catch (e) {
      if (!alive.current) return;
      setState({ s: 'error', preview, message: errorMessage(e), file });
      onChange({ kind: 'keep' });
    }
  };

  const reset = () => { setState({ s: 'idle' }); onChange({ kind: 'keep' }); };
  const shown = state.s === 'removed' ? null
    : state.s === 'uploading' || state.s === 'ready' ? state.preview
    : current;
  const pct = state.s === 'uploading' ? Math.round(state.ratio * 100) : 0;

  return (
    <div className="field photo-field">
      <span>{label}</span>
      <div className="photo-box" data-state={state.s}>
        <div className="photo-frame">
          <Photo src={shown} alt="Aperçu de la photo" />
          {state.s === 'uploading' && (
            <div className="photo-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Envoi de la photo">
              <div className="bar"><i style={{ width: `${Math.max(4, pct)}%` }} /></div>
              <span>{pct < 100 ? `Envoi… ${pct} %` : 'Enregistrement sur le stockage…'}</span>
            </div>
          )}
        </div>
        <div className="photo-side">
          {enabled === false ? (
            <div className="notice"><Icon name="info" />Photos non configurées sur le serveur (UPLOADTHING_TOKEN). La fiche peut être enregistrée sans photo.</div>
          ) : (
            <>
              <div className="photo-status" aria-live="polite">
                {state.s === 'idle' && (current ? 'Photo actuelle.' : 'Aucune photo : le visuel Jar’Monie est affiché.')}
                {state.s === 'uploading' && <>Envoi de <strong>{state.name}</strong>…</>}
                {state.s === 'ready' && <><Icon name="check" size={16} />Nouvelle photo prête : elle remplacera l’actuelle à l’enregistrement.</>}
                {state.s === 'removed' && 'La photo sera retirée à l’enregistrement.'}
              </div>
              {state.s === 'error' && <div className="notice danger" role="alert"><Icon name="alert" />{state.message}</div>}
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-sm" disabled={busy || enabled === null} onClick={() => input.current?.click()}>
                  <Icon name="image" size={16} />{current || state.s === 'ready' ? 'Remplacer la photo' : 'Choisir une photo'}
                </button>
                {state.s === 'error' && state.file && <button type="button" className="btn btn-sm" onClick={() => void send(state.file!)}><Icon name="refresh" size={16} />Réessayer</button>}
                {(state.s === 'ready' || state.s === 'removed' || state.s === 'error') && <button type="button" className="btn btn-sm btn-ghost" onClick={reset}>Annuler</button>}
                {current && state.s === 'idle' && (
                  <button type="button" className="btn btn-sm btn-ghost danger-text" onClick={() => { setState({ s: 'removed' }); onChange({ kind: 'remove' }); }}>
                    <Icon name="trash" size={16} />Retirer
                  </button>
                )}
              </div>
              <span className="field-hint">JPEG, PNG ou WebP · 5 Mo maximum.</span>
            </>
          )}
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Fichier photo"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void send(f); }} />
        </div>
      </div>
    </div>
  );
}
