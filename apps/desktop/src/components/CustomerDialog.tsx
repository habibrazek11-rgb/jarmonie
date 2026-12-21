import { useState } from 'react';
import {
  CHANNEL_LABELS, CHANNELS, daysInMonth, formatDT, formatPhone, normalizePhone, pointsBlocks, pointsOf, REWARD_STATUS_LABELS,
  type Channel, type ClubCustomer, type ClubCustomerInput, type ClubLookup, type ClubReward, type RewardStatus,
} from '@jarmonie/shared';
import { useSession } from '../session';
import { call, errorMessage } from '../lib/api';
import { useToast } from './Toasts';
import { Icon } from './Icon';
import { Modal } from './Modal';

export const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const dayMonth = (day: number, month: number) => `${day === 1 ? '1er' : day} ${MONTHS[month - 1]}`;
const dateFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', day: 'numeric', month: 'short', year: 'numeric' });
export const shortDate = (iso: string) => dateFmt.format(new Date(iso));

/** Avantage en clair : « Pot de miel », « Bon de 15 DT (−15,000 TND) ». */
export const rewardText = (r: ClubReward) => (r.kind === 'montant' ? `${r.label} (−${formatDT(r.value!)})` : r.kind === 'pourcentage' ? `${r.label} (−${r.value} %)` : r.label ?? '');
/** Points retirés quand le client reçoit ce cadeau : ceux qui l'ont fait gagner, dans la limite de son solde. */
export const giftPoints = (r: ClubReward, balance: number) => pointsOf(Math.max(0, Math.min(r.threshold, balance)));
const REWARD_BADGE: Record<RewardStatus, string> = { signalee: 'low', validee: 'info', proposee: 'info', utilisee: 'ok', annulee: 'neutral' };
export const RewardBadge = ({ status }: { status: RewardStatus }) => <span className={`badge ${REWARD_BADGE[status]}`}>{REWARD_STATUS_LABELS[status]}</span>;

export function ChannelBadges({ channels }: { channels: Channel[] }) {
  if (!channels.length) return <span className="badge neutral">Aucun message</span>;
  return <span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>{channels.map((c) => <span key={c} className="badge ok"><Icon name="check" size={12} />{CHANNEL_LABELS[c]}</span>)}</span>;
}

export function CustomerKpis({ customer }: { customer: ClubCustomer }) {
  return (
    <dl className="profile-kpis club-kpis">
      <div><dt>Total des achats</dt><dd className="money">{formatDT(customer.net)}</dd></div>
      <div><dt>Points</dt><dd className="num">{Math.max(0, pointsOf(customer.balance))}</dd></div>
      <div><dt>Visites</dt><dd className="num">{customer.visits}</dd></div>
      <div><dt>Dernière visite</dt><dd>{customer.lastVisitAt ? shortDate(customer.lastVisitAt) : 'Aucune'}</dd></div>
    </dl>
  );
}

/** Fiche client : création ou modification. Les accords sont séparés de l'inscription et décochés par défaut. */
export function CustomerForm({ customer, phone, onSaved, onCancel }: { customer?: ClubCustomer; phone?: string; onSaved: (found: ClubLookup) => void; onCancel: () => void }) {
  const s = useSession();
  const [f, setF] = useState({
    firstName: customer?.firstName ?? '', phone: formatPhone(customer?.phone ?? phone ?? ''), email: customer?.email ?? '', area: customer?.area ?? '',
    birthDay: customer?.birthDay ?? null, birthMonth: customer?.birthMonth ?? null, deliveryAddress: customer?.deliveryAddress ?? '', channels: customer?.channels ?? [] as Channel[],
  });
  // L'essentiel d'abord : prénom, téléphone, accords. Le reste s'ouvre à la demande.
  const [more, setMore] = useState(!!(customer?.email || customer?.area || customer?.birthDay || customer?.deliveryAddress));
  const [delivery, setDelivery] = useState(!!customer?.deliveryAddress);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof f>) => { setError(''); setF((x) => ({ ...x, ...patch })); };
  const phoneLocked = !!customer && !s.can('club.manage');

  const save = async () => {
    const normalized = normalizePhone(f.phone);
    if (!f.firstName.trim()) return setError('Indiquez le prénom du client.');
    if (!normalized) return setError('Numéro invalide : 8 chiffres, ou +indicatif pour un numéro étranger.');
    if ((f.birthDay === null) !== (f.birthMonth === null)) return setError('Anniversaire : indiquez le jour et le mois, ou laissez les deux vides.');
    const body: ClubCustomerInput = {
      firstName: f.firstName, phone: normalized, email: f.email.trim() || null, area: f.area.trim() || null, birthDay: f.birthDay, birthMonth: f.birthMonth,
      deliveryAddress: delivery ? f.deliveryAddress.trim() || null : null, channels: f.channels,
    };
    setBusy(true);
    try {
      onSaved((await call<{ found: ClubLookup }>(customer ? 'PUT' : 'POST', customer ? `/club/customers/${customer.id}` : '/club/customers', body)).found);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={customer ? `Fiche de ${customer.firstName}` : 'Nouveau client du Club'} onClose={onCancel} locked={busy}
      footer={<><button className="btn" onClick={onCancel}>Annuler</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />{customer ? 'Enregistrer' : 'Inscrire le client'}</button></>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid-2">
          <label className="field"><span>Prénom *</span><input className="input" name="firstName" value={f.firstName} maxLength={60} autoComplete="off" data-autofocus onChange={(e) => set({ firstName: e.target.value })} /></label>
          <label className="field"><span>Téléphone *</span>
            <input className="input num" name="phone" type="tel" value={f.phone} maxLength={25} autoComplete="off" readOnly={phoneLocked} onChange={(e) => set({ phone: e.target.value })} />
            {phoneLocked && <span className="field-hint">Modifiable par le responsable.</span>}
          </label>
        </div>
        {more && <><div className="grid-2">
          <label className="field"><span>Ville ou quartier</span><input className="input" name="area" value={f.area} maxLength={80} autoComplete="off" onChange={(e) => set({ area: e.target.value })} /></label>
          <div className="field"><span id="birthday-label">Anniversaire (jour et mois)</span>
            <div className="birthday" role="group" aria-labelledby="birthday-label">
              <select className="select num" name="birthDay" aria-label="Jour" value={f.birthDay ?? ''} onChange={(e) => set({ birthDay: Number(e.target.value) || null })}>
                <option value="">Jour</option>
                {Array.from({ length: f.birthMonth ? daysInMonth(f.birthMonth) : 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </select>
              <select className="select" name="birthMonth" aria-label="Mois" value={f.birthMonth ?? ''}
                onChange={(e) => { const m = Number(e.target.value) || null; set({ birthMonth: m, birthDay: m && f.birthDay && f.birthDay > daysInMonth(m) ? null : f.birthDay }); }}>
                <option value="">Mois</option>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
            </div>
          </div>
        </div>
        <label className="field"><span>Email</span>
          <input className="input" name="email" type="email" value={f.email} maxLength={120} autoComplete="off"
            onChange={(e) => set({ email: e.target.value, ...(e.target.value.trim() ? {} : { channels: f.channels.filter((c) => c !== 'email') }) })} />
        </label>
        {delivery ? (
          <label className="field"><span>Adresse de livraison</span>
            <textarea className="textarea" name="deliveryAddress" rows={2} style={{ minHeight: 60 }} value={f.deliveryAddress} maxLength={300} onChange={(e) => set({ deliveryAddress: e.target.value })} />
            <span className="field-hint">Uniquement pour une livraison.</span>
          </label>
        ) : <button type="button" className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setDelivery(true)}>+ Adresse, seulement pour une livraison</button>}</>}
        {!more && <button type="button" className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setMore(true)}>+ Ajouter anniversaire, ville ou email</button>}
        <fieldset className="consent">
          <legend>« Voulez-vous recevoir nos offres ? »</legend>
          <p>Cochez seulement ce que le client accepte. S’il dit non, ne cochez rien.</p>
          {CHANNELS.filter((c) => c !== 'email' || more).map((c) => {
            const off = c === 'email' && !f.email.trim();
            return (
              <label key={c} className="check">
                <input type="checkbox" name={`consent-${c}`} checked={f.channels.includes(c)} disabled={off}
                  onChange={(e) => set({ channels: e.target.checked ? [...f.channels, c] : f.channels.filter((x) => x !== c) })} />
                <span>Oui, par {CHANNEL_LABELS[c]}{off && <span className="muted"> (indiquez d’abord l’email)</span>}</span>
              </label>
            );
          })}
        </fieldset>
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** Récompenses à la caisse : proposer, remettre un cadeau, ou utiliser la remise à l'encaissement. */
function RewardLine({ reward, balance, onChange }: { reward: ClubReward; balance: number; onChange: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (action: 'propose' | 'use', done: string) => {
    setBusy(true);
    try {
      const { pointsTaken } = await call<{ pointsTaken: number }>('POST', `/club/rewards/${reward.id}/${action}`, {});
      toast('success', pointsTaken ? `${done} ${pointsTaken} points retirés.` : done);
    } catch (e) {
      toast('error', errorMessage(e));
    }
    setBusy(false);
    onChange();
  };
  const points = giftPoints(reward, balance);
  if (reward.status === 'signalee') {
    return <li><Icon name="gift" /><div><strong>Ce client a gagné un cadeau</strong><small>Le responsable doit le choisir.</small></div><RewardBadge status="signalee" /></li>;
  }
  return (
    <li className="ready"><Icon name="gift" />
      <div><strong>{rewardText(reward)}</strong><small>{reward.status === 'proposee' ? 'Le client est prévenu' : 'Annoncez-le au client'}{reward.kind !== 'cadeau' && ' · à utiliser au moment de payer'}{points > 0 && ` · ${points} points seront retirés`}</small></div>
      <div className="row">
        {reward.status === 'validee' && <button className="btn btn-sm" disabled={busy} onClick={() => void act('propose', 'Noté : le client est prévenu.')}>Client prévenu</button>}
        {reward.kind === 'cadeau' && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void act('use', `Cadeau donné à ${reward.customerName}.`)}><Icon name="check" size={16} />Cadeau donné</button>}
      </div>
    </li>
  );
}

/** Client du Club à la caisse : recherche par numéro exact, inscription, fiche, récompenses et désinscription. */
export function CustomerDialog({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const found = s.customer;
  const [mode, setMode] = useState<'view' | 'new' | 'edit' | 'stop'>('view');
  const [phone, setPhone] = useState('');
  const [missing, setMissing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const search = async (value = phone) => {
    if (!normalizePhone(value)) return setError('Numéro invalide : 8 chiffres, ou +indicatif pour un numéro étranger.');
    setBusy(true);
    setError('');
    setMissing(null);
    try {
      const r = await call<{ phone: string; found: ClubLookup | null }>('POST', '/club/lookup', { phone: value });
      if (r.found) s.setCustomer(r.found);
      else setMissing(r.phone);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    try {
      s.setCustomer((await call<{ found: ClubLookup }>('POST', '/club/unsubscribe', { phone: found!.customer.phone })).found);
      toast('success', `${found!.customer.firstName} ne recevra plus de messages.`);
      setMode('view');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'new' || (mode === 'edit' && found)) {
    return (
      <CustomerForm key={mode} customer={mode === 'edit' ? found!.customer : undefined} phone={missing ?? phone} onCancel={() => setMode('view')}
        onSaved={(x) => { s.setCustomer(x); setMode('view'); toast('success', mode === 'new' ? `${x.customer.firstName} fait partie du Club.` : 'Fiche enregistrée.'); }} />
    );
  }

  if (!found) {
    return (
      <Modal key="search" title="Client du Club" onClose={onClose}
        footer={<><button className="btn" onClick={onClose}>Vendre sans fiche</button>
          {missing
            ? <button className="btn btn-primary" onClick={() => setMode('new')}><Icon name="plus" size={18} />Créer sa fiche</button>
            : <button className="btn btn-primary" disabled={busy || !phone.trim()} onClick={() => void search()}><Icon name="search" size={18} />Rechercher</button>}</>}>
        <label className="field"><span>Numéro de téléphone</span>
          <input className="input num input-lg" type="tel" name="club-phone" value={phone} maxLength={25} data-autofocus autoComplete="off" placeholder="20 123 456"
            onChange={(e) => { setPhone(e.target.value); setMissing(null); setError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (missing) setMode('new'); else void search(); } }} />
        </label>
        {busy && <div className="row muted" role="status"><Icon name="refresh" size={18} className="spin" />Recherche…</div>}
        {missing && <div className="notice info" role="status"><Icon name="info" /><div><strong>Aucune fiche pour le {formatPhone(missing)}</strong>Créez-la si le client le souhaite. Il peut aussi acheter sans fiche.</div></div>}
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
      </Modal>
    );
  }

  const { customer, settings, rewards } = found;
  const blocks = pointsBlocks(customer.balance, settings);
  const open = rewards.filter((r) => r.status !== 'utilisee');
  const received = rewards.filter((r) => r.status === 'utilisee');
  if (mode === 'stop') {
    return (
      <Modal key="stop" title={`Ne plus écrire à ${customer.firstName} ?`} onClose={() => setMode('view')} locked={busy}
        footer={<><button className="btn" onClick={() => setMode('view')}>Annuler</button><button className="btn btn-danger" data-autofocus disabled={busy} onClick={() => void stop()}>Oui, ne plus envoyer</button></>}>
        <p style={{ margin: 0 }}>{customer.firstName} ne recevra plus aucun message, y compris ceux déjà programmés. Ses points et ses cadeaux sont conservés.</p>
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
      </Modal>
    );
  }
  return (
    <Modal key="card" title="Client du Club" onClose={onClose}
      footer={<><button className="btn push-left" onClick={() => { s.setCustomer(null); setPhone(''); setMissing(null); }}>Retirer de la vente</button>
        <button className="btn btn-primary" data-autofocus onClick={onClose}><Icon name="check" size={18} />Continuer la vente</button></>}>
      <div className="spread">
        <div className="account-head"><span className="avatar">{customer.firstName.slice(0, 2).toUpperCase()}</span>
          <div><strong>{customer.firstName}</strong><span className="muted num">{formatPhone(customer.phone)}{customer.area && ` · ${customer.area}`}</span></div></div>
        <button className="btn btn-sm" onClick={() => setMode('edit')}><Icon name="edit" size={16} />Modifier</button>
      </div>
      <div className="points-hero">
        <strong className="num">{Math.max(0, pointsOf(customer.balance))}<small>points</small></strong>
        <span>{blocks > 0
          ? <><b>{formatDT(blocks * settings.pointsValue)} de remise possible</b>À utiliser au moment de payer, si le client le veut.</>
          : <><b>Encore {pointsOf(settings.pointsBlock) - pointsOf(customer.balance)} points</b>pour gagner {formatDT(settings.pointsValue)} de remise.</>}</span>
      </div>
      <p className="muted club-facts">{customer.lastVisitAt ? `${customer.visits} visite${customer.visits > 1 ? 's' : ''} · ${formatDT(customer.net)} d’achats · Dernière visite le ${shortDate(customer.lastVisitAt)}` : 'Première visite'}</p>
      {open.length > 0 && <ul className="reward-list">{open.map((r) => <RewardLine key={r.id} reward={r} balance={customer.balance} onChange={() => void s.refreshCustomer()} />)}</ul>}
      {received.length > 0 && (
        <div><div className="form-title">Déjà reçu</div>
          <ul className="plain-list">{received.map((r) => <li key={r.id}><span>{rewardText(r)}</span><span className="muted">{shortDate(r.usedAt!)}{r.usedTicket && ` · ${r.usedTicket}`}</span></li>)}</ul></div>
      )}
      <div className="spread club-consents"><div><div className="form-title">Accepte nos offres par</div><ChannelBadges channels={customer.channels} /></div>
        {customer.channels.length > 0 && <button className="btn btn-sm btn-danger" onClick={() => { setError(''); setMode('stop'); }}>Ne plus envoyer</button>}</div>
    </Modal>
  );
}
