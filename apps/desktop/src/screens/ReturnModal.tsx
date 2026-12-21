import { useRef, useState } from 'react';
import { formatAmount, refundDue, type PaymentMethod, type ReturnRequest, type Sale } from '@jarmonie/shared';
import { Modal } from '../components/Modal';
import { Icon } from '../components/Icon';
import { useToast } from '../components/Toasts';
import { call, errorMessage } from '../lib/api';
import { useSession } from '../session';

const REASONS = ['Article rendu', 'Produit abîmé', 'Erreur de saisie', 'Client non satisfait'];

/** Retour d'une partie ou de la totalité d'un ticket. Le serveur recalcule le montant et refuse un écart. */
export function ReturnModal({ sale, onClose, onDone }: { sale: Sale; onClose: () => void; onDone: (sale: Sale) => void }) {
  const s = useSession();
  const toast = useToast();
  const [qty, setQty] = useState<Record<number, number>>({});
  const [method, setMethod] = useState<PaymentMethod>(sale.payment.method);
  const [restock, setRestock] = useState(true);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Même clé tant que le retour n'est pas confirmé : une réponse perdue ne rembourse jamais deux fois.
  const key = useRef(crypto.randomUUID());

  const lines = sale.lines.filter((l) => l.quantity > l.returned);
  const picked = lines.filter((l) => qty[l.id]);
  const gross = picked.reduce((n, l) => n + l.unitPrice * qty[l.id]!, 0);
  const refund = refundDue(sale, sale.returnedValue, sale.returnedValue + gross);
  const change = (id: number, n: number) => { setError(''); setQty((q) => ({ ...q, [id]: n })); };

  const save = async () => {
    if (!picked.length) return setError('Choisissez les articles rendus.');
    if (!reason.trim()) return setError('Indiquez le motif du retour.');
    setBusy(true);
    setError('');
    const body: ReturnRequest = { idempotencyKey: key.current, lines: picked.map((l) => ({ lineId: l.id, quantity: qty[l.id]! })), method, restock, reason, expectedRefund: refund };
    try {
      const r = await call<{ sale: Sale }>('POST', `/sales/${sale.id}/returns`, body);
      toast('success', `Retour enregistré : ${formatAmount(refund)} TND à rembourser ${method === 'especes' ? 'en espèces' : 'sur la carte'}.`);
      void s.reloadCatalog();
      void s.reloadCash();
      onDone(r.sale);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={`Retour sur le ticket ${sale.ticketNumber}`} onClose={onClose} locked={busy}
      footer={<><button className="btn" disabled={busy} onClick={onClose}>Annuler</button>
        <button className="btn btn-primary" disabled={busy || !picked.length || s.cash === null} onClick={() => void save()}><Icon name="undo" size={18} />{busy ? 'Enregistrement…' : `Rembourser ${formatAmount(refund)} TND`}</button></>}>
      {s.cash === null && <div className="notice warning"><Icon name="lock" />La caisse est fermée : ouvrez-la pour enregistrer un retour.</div>}
      <div className="spread"><span className="form-title">Articles rendus</span>
        <button className="link" onClick={() => setQty(Object.fromEntries(lines.map((l) => [l.id, l.quantity - l.returned])))}>Tout le ticket</button></div>
      <ul className="return-lines">
        {lines.map((l) => {
          const left = l.quantity - l.returned;
          const n = qty[l.id] ?? 0;
          return (
            <li key={l.id} data-on={n > 0 || undefined}>
              <div><strong>{l.name}{l.variant ? ` ${l.variant}` : ''}</strong><small className="num">{formatAmount(l.unitPrice)} · {left} vendu{left > 1 ? 's' : ''}{l.returned > 0 && `, ${l.returned} déjà retourné${l.returned > 1 ? 's' : ''}`}</small></div>
              <div className="qty">
                <button disabled={n <= 0} onClick={() => change(l.id, n - 1)} aria-label={`Retirer un ${l.name}`}><Icon name="minus" size={16} /></button>
                <input className="num" inputMode="numeric" value={n} aria-label={`Quantité rendue : ${l.name}`} onFocus={(e) => e.target.select()}
                  onChange={(e) => change(l.id, Math.min(left, parseInt(e.target.value.replace(/\D/g, '') || '0', 10)))} />
                <button disabled={n >= left} onClick={() => change(l.id, n + 1)} aria-label={`Ajouter un ${l.name}`}><Icon name="plus" size={16} /></button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="grid-2">
        <div className="field"><span>Remboursement</span>
          <div className="seg" role="group" aria-label="Remboursement">
            <button aria-pressed={method === 'especes'} onClick={() => setMethod('especes')}><Icon name="cash" size={16} />Espèces</button>
            <button aria-pressed={method === 'carte'} onClick={() => setMethod('carte')}><Icon name="card" size={16} />Carte</button>
          </div>
        </div>
        <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /><span>Remettre en stock</span></label>
      </div>
      <label className="field"><span>Motif *</span><input className="input" name="reason" value={reason} maxLength={120} onChange={(e) => { setReason(e.target.value); setError(''); }} /></label>
      <div className="quick-reasons">{REASONS.map((r) => <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div>
      {sale.discount > 0 && gross > 0 && <span className="field-hint">La remise du ticket est déduite en proportion : {formatAmount(gross)} d’articles, {formatAmount(refund)} à rembourser.</span>}
      {method === 'carte' && picked.length > 0 && <div className="notice info"><Icon name="card" />Faites aussi le remboursement sur le terminal de paiement.</div>}
      {sale.club && gross > 0 && <span className="field-hint">Client du Club : {sale.club.firstName}. Son cumul et ses points seront mis à jour.</span>}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
