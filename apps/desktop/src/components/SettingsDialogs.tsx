import { useState } from 'react';
import type { ShopSettings } from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from './Toasts';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { call, errorMessage } from '../lib/api';

/** Informations de la boutique imprimées sur le ticket (administrateur). */
export function ShopDialog({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [f, setF] = useState<ShopSettings>(s.settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await call<{ settings: ShopSettings }>('PUT', '/settings', { ...f, addressLines: f.addressLines.filter((l) => l.trim()) });
      s.setSettings(r.settings);
      toast('success', 'Informations de la boutique enregistrées.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Boutique et ticket" onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer</button></>}>
      <label className="field"><span>Nom</span><input className="input" value={f.shopName} onChange={(e) => setF({ ...f, shopName: e.target.value })} data-autofocus /></label>
      <label className="field"><span>Adresse (une ligne par ligne de ticket)</span>
        <textarea className="textarea" rows={3} value={f.addressLines.join('\n')} onChange={(e) => setF({ ...f, addressLines: e.target.value.split('\n').slice(0, 4) })} />
      </label>
      <div className="grid-2">
        <label className="field"><span>Téléphone</span><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label className="field"><span>Matricule fiscal</span><input className="input" value={f.taxId} onChange={(e) => setF({ ...f, taxId: e.target.value })} /></label>
      </div>
      <label className="field"><span>Message de bas de ticket</span><input className="input" value={f.ticketFooter} onChange={(e) => setF({ ...f, ticketFooter: e.target.value })} maxLength={160} /></label>
      <div className="grid-2">
      <label className="field"><span>Remise maximale d’un caissier (%)</span>
        <input className="input num" inputMode="numeric" value={f.cashierMaxDiscountPercent}
          onChange={(e) => setF({ ...f, cashierMaxDiscountPercent: Math.min(100, parseInt(e.target.value.replace(/\D/g, '') || '0', 10)) })} />
        <span className="field-hint">Contrôlée à chaque encaissement.</span>
      </label>
      <label className="field"><span>Ticket de réduction (%)</span>
        <input className="input num" inputMode="numeric" name="couponPercent" value={f.couponPercent}
          onChange={(e) => setF({ ...f, couponPercent: Math.min(100, parseInt(e.target.value.replace(/\D/g, '') || '0', 10)) })} />
        <span className="field-hint">Proposé à l’encaissement. 0 : désactivé.</span>
      </label>
      </div>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
