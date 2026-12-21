import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatAmount, formatDT, formatTND, pointsBlocks, pointsOf,
  type CheckoutLineInput, type CheckoutRequest, type Discount, type Millimes, type PaymentMethod, type Sale, type Totals,
} from '@jarmonie/shared';
import { Modal } from '../components/Modal';
import { Icon } from '../components/Icon';
import { MoneyInput } from '../components/MoneyInput';
import { giftPoints, rewardText } from '../components/CustomerDialog';
import type { ApiFailure } from '../lib/api';
import { useSession } from '../session';
import { pending, submitCheckout, verifyCheckout, type PendingCheckout } from '../lib/pending';

interface Props {
  lines: CheckoutLineInput[];
  discount: Discount;
  onDiscount: (d: Discount) => void;
  totals: Totals;
  itemCount: number;
  /** Encaissement non confirmé à reprendre (après coupure ou redémarrage). */
  resume?: PendingCheckout;
  onCancel: () => void;
  onAbandonResume: (p: PendingCheckout) => void;
  onRejected: (e: ApiFailure) => void;
  onDone: (sale: Sale, recovered: boolean) => void;
}

type Phase =
  | { kind: 'form' }
  | { kind: 'submitting' }
  | { kind: 'uncertain'; message: string; checking: boolean }
  | { kind: 'absent' };

/** Montants « ronds » proposés pour un paiement en espèces. */
function quickAmounts(total: Millimes): Millimes[] {
  const out = new Set<Millimes>();
  for (const step of [1000, 5000, 10_000, 20_000, 50_000]) {
    const v = Math.ceil(total / step) * step;
    if (v > total) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 4);
}

export function CheckoutModal({ lines, discount, onDiscount, totals, itemCount, resume, onCancel, onAbandonResume, onRejected, onDone }: Props) {
  const s = useSession();
  const [method, setMethod] = useState<PaymentMethod>('especes');
  const [cash, setCash] = useState<Millimes | null>(null);
  const [cardRef, setCardRef] = useState('');
  const [cardConfirmed, setCardConfirmed] = useState(false);
  const [phase, setPhase] = useState<Phase>(resume ? { kind: 'uncertain', message: '', checking: true } : { kind: 'form' });
  const current = useRef<PendingCheckout | null>(resume ?? null);
  // Une clé par tentative d'encaissement : réutilisée telle quelle pour toute nouvelle tentative de cette même vente.
  const key = useRef<string>(resume?.request.idempotencyKey ?? crypto.randomUUID());
  const cashRef = useRef<HTMLInputElement>(null);

  const total = resume ? resume.request.expectedTotal : totals.total;
  const change = cash != null ? cash - total : null;
  const canSubmit = method === 'especes' ? cash != null && cash >= total : cardConfirmed;

  const { couponPercent } = s.settings;
  const coupon = discount.type === 'coupon';
  // Remise saisie avant le ticket de réduction : rétablie si on le retire (les deux ne se cumulent pas).
  const previous = useRef<Discount>(coupon || discount.type === 'points' || discount.type === 'reward' ? { type: 'none' } : discount);
  /** Une seule remise à la fois : null retire celle en cours et rétablit la précédente. */
  const choose = (d: Discount | null) => {
    if (discount.type !== 'coupon' && discount.type !== 'points' && discount.type !== 'reward') previous.current = discount;
    onDiscount(d ?? previous.current);
    // Le total change : un montant « Exact » ou un paiement déjà confirmé sur le terminal ne vaut plus.
    if (cash === total) setCash(null);
    setCardConfirmed(false);
    if (method === 'especes') setTimeout(() => cashRef.current?.focus(), 0);
  };
  const replaces = discount.type !== 'none' ? 'Remplace la remise en cours' : '';
  const club = resume ? null : s.customer;
  const maxBlocks = club ? pointsBlocks(club.customer.balance, club.settings, totals.subtotal) : 0;
  const usedBlocks = club && discount.type === 'points' ? discount.value / club.settings.pointsValue : 0;
  const rewards = club?.rewards.filter((r) => r.kind && r.kind !== 'cadeau' && (r.status === 'validee' || r.status === 'proposee')) ?? [];

  const send = useCallback(async (p: PendingCheckout) => {
    current.current = p;
    setPhase({ kind: 'submitting' });
    const r = await submitCheckout(p);
    if (r.status === 'ok') onDone(r.sale, r.replayed);
    else if (r.status === 'rejected') onRejected(r.error);
    else setPhase({ kind: 'uncertain', message: r.message, checking: false });
  }, [onDone, onRejected]);

  const verify = useCallback(async () => {
    const p = current.current;
    if (!p) return;
    setPhase((ph) => (ph.kind === 'uncertain' ? { ...ph, checking: true } : ph));
    const r = await verifyCheckout(p.request.idempotencyKey);
    if (r.status === 'found') onDone(r.sale, true);
    else if (r.status === 'absent') setPhase({ kind: 'absent' });
    else setPhase({ kind: 'uncertain', message: r.message, checking: false });
  }, [onDone]);

  // Vérification immédiate à la reprise, puis automatique toutes les 4 s tant que la confirmation manque.
  useEffect(() => {
    if (resume) void verify();
  }, [resume, verify]);
  useEffect(() => {
    if (phase.kind !== 'uncertain' || phase.checking) return;
    const t = setTimeout(() => void verify(), 4000);
    return () => clearTimeout(t);
  }, [phase, verify]);

  const submit = () => {
    if (!canSubmit || phase.kind !== 'form') return;
    const request: CheckoutRequest = {
      idempotencyKey: key.current,
      lines,
      discount,
      payment: method === 'especes' ? { method, cashReceived: cash! } : { method, cardReference: cardRef.trim() || null },
      customerId: s.customer?.customer.id ?? null,
      expectedTotal: total,
    };
    void send({
      request,
      startedAt: new Date().toISOString(),
      customerPhone: s.customer?.customer.phone,
      summary: `${itemCount} article${itemCount > 1 ? 's' : ''} — ${formatTND(total)} — ${method === 'especes' ? 'espèces' : 'carte'}`,
    });
  };

  useEffect(() => {
    if (phase.kind !== 'form') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F1') { e.preventDefault(); setMethod('especes'); setTimeout(() => cashRef.current?.focus(), 0); }
      if (e.key === 'F2') { e.preventDefault(); setMethod('carte'); }
      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); submit(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- États de confirmation ----------
  if (phase.kind === 'submitting') {
    return (
      <Modal title="Encaissement" locked>
        <div className="status-block" role="status" aria-live="assertive">
          <div className="spinner" />
          <h3>Enregistrement de la vente…</h3>
          <span className="muted">Ne fermez pas l’application.</span>
        </div>
      </Modal>
    );
  }

  if (phase.kind === 'uncertain') {
    const p = current.current;
    return (
      <Modal title="Confirmation en attente" locked>
        <div className="notice warning" role="alert">
          <Icon name="wifiOff" />
          <div>
            <strong>La confirmation du serveur n’est pas parvenue.</strong>
            La vente a peut-être été enregistrée. Nous vérifions automatiquement auprès du serveur avant toute nouvelle tentative.
            {p?.request.payment.method === 'carte' && <> <b>Ne relancez pas le paiement sur le terminal.</b></>}
          </div>
        </div>
        {p && <div className="notice info"><Icon name="receipt" /><div><strong>Encaissement concerné</strong>{p.summary}</div></div>}
        <div className="status-block" role="status" aria-live="polite">
          {phase.checking ? <div className="spinner" /> : <Icon name="clock" size={32} />}
          <span className="muted">{phase.checking ? 'Vérification en cours…' : `${phase.message || 'Serveur injoignable.'} Nouvelle vérification dans quelques secondes.`}</span>
        </div>
        <div className="row end">
          <button className="btn btn-primary" disabled={phase.checking} onClick={() => void verify()} data-autofocus>
            <Icon name="refresh" size={18} />Vérifier maintenant
          </button>
        </div>
      </Modal>
    );
  }

  if (phase.kind === 'absent') {
    const p = current.current!;
    return (
      <Modal title="Vente non enregistrée" locked
        footer={<>
          <button className="btn" onClick={() => { pending.clear(); resume ? onAbandonResume(p) : onCancel(); }}>
            Revenir au panier
          </button>
          <button className="btn btn-primary" data-autofocus onClick={() => void send(p)}>
            <Icon name="refresh" size={18} />Réessayer l’encaissement
          </button>
        </>}>
        <div className="notice info">
          <Icon name="info" />
          <div>
            <strong>Le serveur confirme qu’aucune vente n’a été enregistrée pour cet encaissement.</strong>
            Vous pouvez le renvoyer sans risque de doublon : il conserve la même référence.
            {p.request.payment.method === 'carte' && ' Le paiement carte déjà accepté sur le terminal reste valable.'}
          </div>
        </div>
        <div className="notice warning"><Icon name="receipt" /><div><strong>Encaissement</strong>{p.summary}</div></div>
      </Modal>
    );
  }

  // ---------- Formulaire ----------
  return (
    <Modal title="Encaissement" onClose={onCancel}
      footer={<>
        <button className="btn btn-lg" onClick={onCancel}>Annuler</button>
        <button className="btn btn-primary btn-lg" disabled={!canSubmit} onClick={submit}>
          <Icon name="check" />Valider l’encaissement
        </button>
      </>}>
      <div className="pay-total">
        <div className="label">Total à payer · {itemCount} article{itemCount > 1 ? 's' : ''}</div>
        <div className="value money">{formatAmount(total)} <small style={{ fontSize: '1.1rem' }}>TND</small></div>
        {totals.discount > 0 && <div className="muted money">dont remise −{formatAmount(totals.discount)}</div>}
      </div>
      {club && rewards.map((r) => {
        const on = discount.type === 'reward' && discount.rewardId === r.id;
        return (
          <button key={r.id} className="coupon" aria-pressed={on} onClick={() => choose(on ? null : { type: 'reward', rewardId: r.id, mode: r.kind as 'montant' | 'pourcentage', value: r.value! })}>
            <Icon name="gift" size={22} />
            <span><strong>{rewardText(r)}</strong><small>{on ? 'Appliquée. Touchez pour la retirer.' : replaces || `Le cadeau de ${club.customer.firstName} · ${giftPoints(r, club.customer.balance)} points seront retirés`}</small></span>
            <Icon name={on ? 'check' : 'plus'} size={22} />
          </button>
        );
      })}
      {club && maxBlocks > 0 && (
        <div className="row points-row">
          <button className="coupon" aria-pressed={usedBlocks > 0} onClick={() => choose(usedBlocks > 0 ? null : { type: 'points', value: maxBlocks * club.settings.pointsValue })}>
            <Icon name="heart" size={22} />
            <span><strong>Utiliser ses points (−{formatDT((usedBlocks || maxBlocks) * club.settings.pointsValue)})</strong>
              <small>{usedBlocks > 0 ? `${pointsOf(usedBlocks * club.settings.pointsBlock)} points utilisés. Touchez pour retirer.` : replaces || `${club.customer.firstName} a ${pointsOf(club.customer.balance)} points`}</small></span>
            <Icon name={usedBlocks > 0 ? 'check' : 'plus'} size={22} />
          </button>
          {usedBlocks > 0 && maxBlocks > 1 && (
            <div className="qty" role="group" aria-label="Remises à utiliser">
              <button disabled={usedBlocks <= 1} aria-label="Utiliser moins de points" onClick={() => choose({ type: 'points', value: (usedBlocks - 1) * club.settings.pointsValue })}><Icon name="minus" size={16} /></button>
              <button disabled={usedBlocks >= maxBlocks} aria-label="Utiliser plus de points" onClick={() => choose({ type: 'points', value: (usedBlocks + 1) * club.settings.pointsValue })}><Icon name="plus" size={16} /></button>
            </div>
          )}
        </div>
      )}
      {couponPercent > 0 && s.can('sale.discount') && (
        <button className="coupon" aria-pressed={coupon} onClick={() => choose(coupon ? null : { type: 'coupon', value: couponPercent })}>
          <Icon name="tag" size={22} />
          <span><strong>Ticket de réduction −{couponPercent} %</strong>
            <small>{coupon ? 'Appliqué. Touchez pour le retirer.' : replaces || 'Le client présente son ticket'}</small></span>
          {coupon ? <Icon name="check" size={22} /> : <Icon name="plus" size={22} />}
        </button>
      )}
      <div className="pay-methods" role="radiogroup" aria-label="Mode de paiement">
        <button className="pay-method" role="radio" aria-checked={method === 'especes'} aria-pressed={method === 'especes'}
          onClick={() => { setMethod('especes'); setTimeout(() => cashRef.current?.focus(), 0); }}>
          <Icon name="cash" size={28} />Espèces
        </button>
        <button className="pay-method" role="radio" aria-checked={method === 'carte'} aria-pressed={method === 'carte'} onClick={() => setMethod('carte')}>
          <Icon name="card" size={28} />Carte
        </button>
      </div>

      {method === 'especes' ? (
        <>
          <label className="field">
            <span>Montant reçu</span>
            <div className="cash-wrap">
              <MoneyInput ref={cashRef} value={cash} onChange={setCash} className="cash-input" aria-label="Montant reçu en TND" data-autofocus onEnter={submit} />
              <span className="suffix">TND</span>
            </div>
          </label>
          <div className="quick-cash">
            <button className="btn" onClick={() => setCash(total)}>Exact</button>
            {quickAmounts(total).map((v) => (
              <button key={v} className="btn num" onClick={() => setCash(v)}>{formatAmount(v).replace(/,000$/, '')}</button>
            ))}
          </div>
          <div className={`change${change != null && change < 0 ? ' insufficient' : ''}`} aria-live="polite">
            {change == null ? (
              <><span>Monnaie à rendre</span><span className="value money">—</span></>
            ) : change < 0 ? (
              <><span><Icon name="alert" size={18} style={{ verticalAlign: '-3px', marginRight: 6 }} />Montant insuffisant, il manque</span><span className="value money">{formatAmount(-change)}</span></>
            ) : (
              <><span>Monnaie à rendre</span><span className="value money">{formatAmount(change)}</span></>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="notice info">
            <Icon name="card" />
            <div>
              <strong>Saisissez {formatTND(total)} sur le terminal de paiement.</strong>
              Confirmez ici uniquement après l’acceptation du paiement par le terminal.
            </div>
          </div>
          <label className="field">
            <span>N° d’autorisation ou de transaction (facultatif)</span>
            <input className="input" value={cardRef} onChange={(e) => setCardRef(e.target.value)} maxLength={64} spellCheck={false} />
          </label>
          <label className="check">
            <input type="checkbox" checked={cardConfirmed} onChange={(e) => setCardConfirmed(e.target.checked)} data-autofocus />
            <span><b>Le terminal a accepté le paiement</b> de {formatTND(total)}</span>
          </label>
        </>
      )}
    </Modal>
  );
}
