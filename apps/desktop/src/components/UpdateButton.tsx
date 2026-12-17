import { useEffect, useRef, useState } from 'react';
import { useSession } from '../session';
import { Icon } from './Icon';
import { Modal } from './Modal';

type Found = Awaited<ReturnType<typeof window.jarmonie.update.check>>;

/** « Mise à jour » : relit toutes les données partagées, puis propose la nouvelle version de l'application s'il y en a une. */
export function UpdateButton({ onRefresh }: { onRefresh: () => Promise<boolean> }) {
  const s = useSession();
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  /** null : en cours. */
  const [data, setData] = useState<boolean | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void window.jarmonie.update.check().then((r) => { if (alive.current) setFound((old) => old ?? r); });
    const off = window.jarmonie.update.onProgress((p) => { if (alive.current) setPercent(p); });
    return () => { alive.current = false; off(); };
  }, []);

  const run = () => {
    setOpen(true);
    setError('');
    setData(null);
    setFound(null);
    void Promise.all([s.reloadCatalog(), onRefresh(), s.reloadCash()]).then(([a, b]) => setData(a && b), () => setData(false));
    void window.jarmonie.update.check().then(setFound);
  };
  const install = async () => {
    setError('');
    setPercent(0);
    const r = await window.jarmonie.update.install();
    setPercent(null);
    if (r.ok) setRestarting(true); else setError(r.error);
  };

  const release = found?.ok ? found.release : null;
  const busy = percent !== null || restarting;
  const selling = s.cart.length > 0;
  return (
    <>
      <button className={`btn${release ? ' btn-gold' : ''}`} onClick={run}><Icon name="refresh" size={18} />{release ? 'Mise à jour disponible' : 'Mise à jour'}</button>
      {open && (
        <Modal title="Mise à jour" locked={busy} onClose={() => setOpen(false)}
          footer={restarting ? undefined : (
            <>
              <button className="btn" disabled={busy} onClick={() => setOpen(false)}>{release ? 'Plus tard' : 'Fermer'}</button>
              {release && <button className="btn btn-primary" disabled={busy || selling} onClick={() => void install()}><Icon name="arrowDown" size={18} />{busy ? 'Téléchargement…' : 'Installer maintenant'}</button>}
            </>
          )}>
          <div className={`notice ${data === null ? 'info' : data ? 'success' : 'danger'}`} role="status">
            <Icon name={data === null ? 'refresh' : data ? 'check' : 'alert'} className={data === null ? 'spin' : undefined} />
            <div><strong>{data === null ? 'Lecture des données…' : data ? 'Données à jour' : 'Données non relues'}</strong>
              {data === null ? 'Produits, stocks, caisse et comptes.' : data ? 'Vous voyez ce qui a été enregistré sur tous les postes.' : 'Vérifiez la connexion Internet puis réessayez.'}</div>
          </div>
          {!found ? (
            <div className="notice info" role="status"><Icon name="refresh" className="spin" /><div><strong>Recherche d’une nouvelle version…</strong>Version installée : {s.config.appVersion}</div></div>
          ) : !found.ok ? (
            <div className="notice danger" role="alert"><Icon name="alert" /><div><strong>Nouvelle version non vérifiée</strong>{found.error}</div></div>
          ) : !release ? (
            <div className="notice success" role="status"><Icon name="check" /><div><strong>Application à jour</strong>Version {s.config.appVersion}</div></div>
          ) : (
            <div className="update-card">
              <div className="cell-title">Nouvelle version {release.version}</div>
              <div className="cell-sub">Version installée : {s.config.appVersion} · {Math.round(release.size / 1048576)} Mo à télécharger</div>
              {release.notes && <ul>{release.notes.split('\n').map((n, i) => <li key={i}>{n}</li>)}</ul>}
              {percent !== null && <div className="update-progress"><progress max={100} value={percent} aria-label="Téléchargement" /><span className="num">{percent} %</span></div>}
              <div className="field-hint">{restarting ? 'Installation en cours : l’application se ferme puis se rouvre. N’éteignez pas le PC.'
                : 'L’application se ferme, s’installe puis se rouvre. Il faudra vous reconnecter. Vos données restent en ligne.'}</div>
            </div>
          )}
          {release && selling && <div className="notice warning"><Icon name="alert" />Une vente est en cours : encaissez-la ou videz le panier avant d’installer.</div>}
          {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        </Modal>
      )}
    </>
  );
}
