import { useState } from 'react';
import { Icon } from './Icon';
import { useToast } from './Toasts';

/** « Actualiser » : montre le chargement, puis confirme. onRefresh renvoie false si l'échec a déjà été signalé. */
export function RefreshButton({ onRefresh, done, className = 'btn' }: { onRefresh: () => Promise<boolean>; done: string; className?: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      if (await onRefresh()) toast('success', done);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className={className} disabled={busy} aria-busy={busy} onClick={() => void run()}>
      <Icon name="refresh" size={18} className={busy ? 'spin' : undefined} />{busy ? 'Actualisation…' : 'Actualiser'}
    </button>
  );
}
