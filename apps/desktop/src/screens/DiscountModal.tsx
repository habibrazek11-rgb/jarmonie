import { useState } from 'react';
import { computeTotals, formatAmount, type Discount, type Millimes } from '@jarmonie/shared';
import { Modal } from '../components/Modal';
import { Icon } from '../components/Icon';
import { MoneyInput } from '../components/MoneyInput';
import { useSession } from '../session';

export function DiscountModal({ subtotal, current, onApply, onClose }: { subtotal: Millimes; current: Discount; onApply: (d: Discount) => void; onClose: () => void }) {
  const s = useSession();
  const [type, setType] = useState<'percent' | 'amount'>(current.type === 'amount' ? 'amount' : 'percent');
  const [percent, setPercent] = useState(current.type === 'percent' ? String(current.value) : '');
  const [amount, setAmount] = useState<Millimes | null>(current.type === 'amount' ? current.value : null);
  const unlimited = s.can('sale.discount.unlimited');
  const max = unlimited ? 100 : s.settings.cashierMaxDiscountPercent;

  const pct = parseInt(percent, 10);
  const d: Discount = type === 'percent'
    ? (Number.isInteger(pct) && pct > 0 ? { type: 'percent', value: pct } : { type: 'none' })
    : (amount && amount > 0 ? { type: 'amount', value: amount } : { type: 'none' });
  let preview = { subtotal, discount: 0, total: subtotal, discountBasisPoints: 0 };
  let invalid = '';
  try {
    preview = computeTotals([{ unitPrice: subtotal, quantity: 1 }], d);
  } catch {
    invalid = 'Valeur de remise invalide.';
  }
  if (!invalid && type === 'percent' && pct > 100) invalid = 'Le pourcentage ne peut dépasser 100 %.';
  if (!invalid && type === 'amount' && amount != null && amount > subtotal) invalid = 'La remise dépasse le sous-total.';
  if (!invalid && preview.discountBasisPoints > max * 100) invalid = `Remise limitée à ${max} % pour votre profil. Demandez à un administrateur.`;

  return (
    <Modal title="Remise sur la vente" onClose={onClose}
      footer={<>
        {current.type !== 'none' && <button className="btn btn-danger" onClick={() => onApply({ type: 'none' })} style={{ marginRight: 'auto' }}>Supprimer la remise</button>}
        <button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn btn-primary" disabled={!!invalid} onClick={() => onApply(d)}><Icon name="check" size={18} />Appliquer</button>
      </>}>
      <div className="seg" role="group" aria-label="Type de remise">
        <button aria-pressed={type === 'percent'} onClick={() => setType('percent')}><Icon name="percent" size={16} />Pourcentage</button>
        <button aria-pressed={type === 'amount'} onClick={() => setType('amount')}>Montant (TND)</button>
      </div>
      {type === 'percent' ? (
        <label className="field">
          <span>Remise en %</span>
          <input className="input num" inputMode="numeric" value={percent} data-autofocus aria-invalid={!!invalid}
            onChange={(e) => setPercent(e.target.value.replace(/\D/g, '').slice(0, 3))}
            onKeyDown={(e) => { if (e.key === 'Enter' && !invalid) onApply(d); }} />
        </label>
      ) : (
        <label className="field">
          <span>Montant de la remise</span>
          <MoneyInput value={amount} onChange={setAmount} data-autofocus aria-label="Montant de la remise en TND" onEnter={() => { if (!invalid) onApply(d); }} />
        </label>
      )}
      <span className="field-hint">{unlimited ? 'Profil administrateur : remise non plafonnée.' : `Plafond caissier : ${max} % du sous-total (contrôlé par le serveur).`}</span>
      {invalid && <div className="field-error" role="alert"><Icon name="alert" size={16} />{invalid}</div>}
      <div className="card card-pad stack" style={{ gap: 4 }}>
        <div className="spread"><span className="muted">Sous-total</span><span className="money">{formatAmount(subtotal)}</span></div>
        <div className="spread"><span className="muted">Remise</span><span className="money">−{formatAmount(preview.discount)}</span></div>
        <div className="spread" style={{ fontWeight: 800, fontSize: '1.2rem' }}><span>Nouveau total</span><span className="money">{formatAmount(preview.total)} TND</span></div>
      </div>
    </Modal>
  );
}
