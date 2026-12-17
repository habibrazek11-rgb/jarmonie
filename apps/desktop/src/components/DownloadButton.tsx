import { useEffect, useRef, useState } from 'react';
import { useSession } from '../session';
import { errorMessage } from '../lib/api';
import type { ReportDoc, ReportFormat } from '../lib/report';
import { Icon } from './Icon';
import { useToast } from './Toasts';

/** « Télécharger » : données de l'écran en PDF ou CSV. Réservé à l'administrateur. build lit les données au moment du clic. */
export function DownloadButton({ build, disabled }: { build: () => ReportDoc | Promise<ReportDoc>; disabled?: boolean }) {
  const s = useSession();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); };
  }, [open]);
  if (s.user.role !== 'admin') return null;

  const run = async (format: ReportFormat) => {
    setOpen(false);
    setBusy(true);
    try {
      const r = await window.jarmonie.report.save(await build(), format, s.settings, s.user.displayName);
      if (r.ok) toast('success', r.message ?? 'Fichier enregistré.');
      else if (!r.canceled) toast('error', r.error);
    } catch (e) {
      toast('error', `Téléchargement impossible : ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="download" ref={ref}>
      <button className="btn" disabled={disabled || busy} aria-busy={busy} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name={busy ? 'refresh' : 'arrowDown'} size={18} className={busy ? 'spin' : undefined} />{busy ? 'Préparation…' : 'Télécharger'}
      </button>
      {open && (
        <div className="download-menu" role="menu">
          <button role="menuitem" autoFocus onClick={() => void run('pdf')}><Icon name="receipt" size={18} /><span><strong>PDF</strong>À lire, imprimer ou envoyer</span></button>
          <button role="menuitem" onClick={() => void run('csv')}><Icon name="grid" size={18} /><span><strong>CSV</strong>À ouvrir dans Excel</span></button>
        </div>
      )}
    </div>
  );
}
