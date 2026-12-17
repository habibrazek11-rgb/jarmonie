import { useEffect, useState } from 'react';
import { useSession } from '../session';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { useToast } from './Toasts';

const when = (iso: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));

/** Sauvegarde sur clé USB et restauration (version autonome, administrateur). */
export function BackupDialog({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState<string | null>(null);
  useEffect(() => { void window.jarmonie.local.lastAutoBackup().then(setAuto); }, []);

  const run = async (kind: 'backup' | 'restore') => {
    setError('');
    setBusy(true);
    const r = await window.jarmonie.local[kind]();
    setBusy(false);
    if (!r.ok) { if (!r.canceled) setError(r.error); return; }
    if (kind === 'backup') toast('success', `Sauvegarde enregistrée et vérifiée : ${r.message}`);
    else {
      toast('success', 'Sauvegarde restaurée. Reconnectez-vous.');
      s.logout();
    }
    onClose();
  };

  return (
    <Modal title="Sauvegarde" onClose={onClose} locked={busy} footer={<button className="btn" disabled={busy} onClick={onClose}>Fermer</button>}>
      <div className="notice info"><Icon name="info" /><div><strong>Toutes les données sont sur ce PC.</strong>
        Enregistrez une sauvegarde sur une clé USB chaque semaine et gardez-la ailleurs : si le PC tombe en panne, elle permet de tout retrouver.</div></div>
      <button className="btn btn-primary btn-lg btn-block" data-autofocus disabled={busy} onClick={() => void run('backup')}>
        <Icon name="arrowDown" size={18} />{busy ? 'Un instant…' : 'Sauvegarder sur une clé USB'}
      </button>
      <button className="btn btn-block" disabled={busy} onClick={() => void run('restore')}><Icon name="refresh" size={18} />Restaurer une sauvegarde</button>
      <span className="field-hint">{auto ? `Dernière sauvegarde automatique sur ce PC : ${when(auto)}.` : 'Une sauvegarde automatique est aussi faite sur ce PC à chaque clôture de caisse et à la fermeture.'}</span>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
