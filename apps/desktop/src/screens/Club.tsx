import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  formatDT, formatPhone, leftToSend, POINTS_LABELS, pointsOf, renderMessage, REWARD_KIND_LABELS, CHANNEL_LABELS,
  type BirthdayRow, type Campaign, type ClubCustomer, type ClubCustomerDetail, type ClubHome, type ClubReward, type ClubSettings, type ClubSummary, type ClubTier, type RewardKind,
} from '@jarmonie/shared';
import { useSession, useSync } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { MoneyInput } from '../components/MoneyInput';
import { Pager } from '../components/Pager';
import { RefreshButton } from '../components/RefreshButton';
import { DownloadButton } from '../components/DownloadButton';
import { ChannelBadges, CustomerForm, CustomerKpis, dayMonth, RewardBadge, rewardText, shortDate } from '../components/CustomerDialog';
import { customersDoc } from '../lib/exports';
import { ApiFailure, call, errorMessage } from '../lib/api';
import { CampaignFlow, CampaignsTab, FollowDialog } from './ClubMessages';
import { MessagingCard, useWish } from './ClubSending';

type Tab = 'accueil' | 'clients' | 'recompenses' | 'messages' | 'anniversaires' | 'reglages';
export type Loader = RefObject<() => Promise<boolean>>;

/** Charge les données de l'onglet, les garde à jour avec les autres postes et les relie au bouton Actualiser. */
export function useTab(load: () => Promise<void>, loader: Loader) {
  const toast = useToast();
  const [failed, setFailed] = useState('');
  const [retry, setRetry] = useState(false);
  const quiet = useRef(false);
  const run = useCallback(async () => {
    try {
      await load();
      setFailed('');
      setRetry(false);
      quiet.current = false;
      return true;
    } catch (e) {
      setFailed(errorMessage(e));
      // Coupure passagère : la page réessaie seule, sans répéter le message d'erreur.
      setRetry(e instanceof ApiFailure && e.isNetwork);
      if (!quiet.current) toast('error', errorMessage(e));
      quiet.current = true;
      return false;
    }
  }, [load, toast]);
  useEffect(() => { loader.current = run; void run(); }, [run, loader]);
  useSync(run);
  useEffect(() => {
    if (!retry) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout>;
    const again = () => { t = setTimeout(() => { void run().then((ok) => { if (!ok && !stop) again(); }); }, 3000); };
    again();
    return () => { stop = true; clearTimeout(t); };
  }, [retry, run]);
  return { reload: run, failed };
}

export function Loading({ failed, retry }: { failed: string; retry: () => void }) {
  return failed
    ? <div className="empty"><Icon name="alert" size={32} /><strong>Chargement impossible</strong><span>{failed}</span><span className="muted">Nouvel essai automatique…</span><button className="btn" onClick={retry}><Icon name="refresh" size={16} />Réessayer</button></div>
    : <div className="empty"><div className="spinner" />Chargement…</div>;
}

export function ClubScreen({ summary }: { summary: ClubSummary | null }) {
  const [tab, setTab] = useState<Tab>('accueil');
  const loader = useRef<() => Promise<boolean>>(async () => true);
  const tabs: [Tab, string, number][] = [
    ['accueil', 'À faire', summary ? summary.rewardsToValidate + summary.campaignsDue + summary.birthdaysToday : 0],
    ['clients', 'Clients', 0], ['recompenses', 'Cadeaux', 0], ['messages', 'Messages', 0], ['anniversaires', 'Anniversaires', 0],
  ];
  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">Fidélité</div><h1>Club Jar’Monie</h1><div className="sub">Récompensez vos clients fidèles</div></div>
        <div className="actions"><button className="btn" aria-pressed={tab === 'reglages'} onClick={() => setTab(tab === 'reglages' ? 'accueil' : 'reglages')}><Icon name="edit" size={18} />Réglages</button><RefreshButton onRefresh={() => loader.current()} done="Club à jour." /></div>
      </div>
      <div className="page-body">
        <div className="toolbar">
          <div className="seg" role="group" aria-label="Rubrique">
            {tabs.map(([t, label, n]) => (
              <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{label}{n > 0 && <span className="todo num" aria-label={`${n} à traiter`}>{n}</span>}</button>
            ))}
          </div>
        </div>
        {tab === 'accueil' && <HomeTab loader={loader} go={setTab} />}
        {tab === 'clients' && <CustomersTab loader={loader} />}
        {tab === 'recompenses' && <RewardsTab loader={loader} />}
        {tab === 'messages' && <CampaignsTab loader={loader} />}
        {tab === 'anniversaires' && <BirthdaysTab loader={loader} />}
        {tab === 'reglages' && <SettingsTab loader={loader} />}
      </div>
    </div>
  );
}

// ---------- À faire ----------
/** Première page : une phrase et un bouton par chose à faire, puis le principe du Club en trois étapes. */
function HomeTab({ loader, go }: { loader: Loader; go: (t: Tab) => void }) {
  const toast = useToast();
  const [d, setD] = useState<ClubHome | null>(null);
  const [reward, setReward] = useState<ClubReward | null>(null);
  const [writing, setWriting] = useState(false);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const load = useCallback(async () => setD(await call<ClubHome>('GET', '/club/home')), []);
  const { reload, failed } = useTab(load, loader);
  const { wish, busy, dialogs } = useWish(() => void reload());
  if (!d) return <Loading failed={failed} retry={() => void reload()} />;
  const nothing = !d.rewards.length && !d.campaigns.length && !d.birthdays.length;
  const tier = [...d.tiers].sort((a, b) => a.threshold - b.threshold)[0];
  const steps: ['heart' | 'tag' | 'gift', string, string][] = [
    ['heart', 'Le client donne son numéro', 'À la caisse, à chaque achat. Pas besoin de carte.'],
    ['tag', 'Il gagne des points', `1 DT dépensé = 1 point. ${pointsOf(d.settings.pointsBlock)} points = ${formatDT(d.settings.pointsValue)} de remise.`],
  ];
  if (tier) steps.push(['gift', 'Vous lui offrez un cadeau', `Quand il achète pour ${formatDT(tier.threshold)} en ${tier.days} jours. L’application vous prévient ici. Ses points sont retirés quand il le reçoit.`]);
  return (
    <div className="club-home">
      <section>
        <h2 className="club-title">À faire aujourd’hui</h2>
        <ul className="todo-list">
          {d.rewards.map((r) => (
            <li key={`r${r.id}`} data-gold><Icon name="gift" size={26} /><div><strong>{r.customerName} a gagné un cadeau</strong><small>{formatDT(r.net)} d’achats en {r.days} jours</small></div>
              <button className="btn btn-primary" onClick={() => setReward(r)}>Choisir le cadeau</button></li>
          ))}
          {d.birthdays.map((b) => (
            <li key={`b${b.customerId}`}><Icon name="heart" size={26} /><div><strong>Anniversaire : {b.firstName}</strong><small>{b.status === 'envoi' || b.status === 'echec' ? <span className="text-danger">Pas envoyé. {b.error}</span> : `${inDaysText(b.inDays)} · le message est déjà écrit`}</small></div>
              <WishButton b={b} busy={busy} wish={wish} /></li>
          ))}
          {d.campaigns.map((c) => (
            <li key={`c${c.id}`}><Icon name="message" size={26} /><div><strong>{c.counts.prevu ? 'Message à envoyer' : 'Message pas envoyé'} : {c.name}</strong><small>{leftToSend(c.counts)} client{leftToSend(c.counts) > 1 ? 's' : ''} à contacter</small></div>
              <button className="btn btn-primary" onClick={() => setCampaign(c)}>{c.counts.prevu ? <><Icon name="send" size={18} />Envoyer à tous</> : 'Voir'}</button></li>
          ))}
          {nothing && <li data-ok><Icon name="check" size={26} /><div><strong>Rien à faire</strong><small>Les cadeaux à choisir et les anniversaires s’affichent ici.</small></div></li>}
        </ul>
        <div className="big-actions">
          <button onClick={() => go('clients')}><Icon name="users" size={26} /><strong>Voir mes clients</strong></button>
          <button onClick={() => setWriting(true)}><Icon name="message" size={26} /><strong>Écrire à mes clients</strong></button>
        </div>
      </section>
      <section className="card card-pad how" aria-label="Comment ça marche">
        <h2>Comment ça marche ?</h2>
        <ol>{steps.map(([icon, title, text], i) => <li key={title}><span className="how-n num">{i + 1}</span><div><strong><Icon name={icon} size={18} />{title}</strong><span>{text}</span></div></li>)}</ol>
      </section>
      {reward && <DecideDialog reward={reward} onClose={() => setReward(null)} onDone={() => { toast('success', 'C’est noté. Le cadeau s’affiche à la caisse.'); setReward(null); void reload(); }} />}
      {writing && <CampaignFlow campaign={null} onClose={() => { setWriting(false); void reload(); }} />}
      {campaign && <FollowDialog campaign={campaign} start={campaign.counts.prevu > 0} onClose={() => { setCampaign(null); void reload(); }} />}
      {dialogs}
    </div>
  );
}

// ---------- Clients ----------
const PAGE_SIZE = 50;
const ONLY = { tous: 'Tous', joignables: 'Acceptent nos offres', sans_accord: 'N’acceptent pas' } as const;
type Only = keyof typeof ONLY;
interface SearchResult { customers: ClubCustomer[]; total: number; members: number; reachable: number; net: number }

function CustomersTab({ loader }: { loader: Loader }) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<Only>('tous');
  const [sort, setSort] = useState('visite');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SearchResult | null>(null);
  const [open, setOpen] = useState<number | 'new' | null>(null);
  useEffect(() => { const t = setTimeout(() => { setQuery(q.trim()); setPage(1); }, 250); return () => clearTimeout(t); }, [q]);
  const last = useRef(0);
  const load = useCallback(async () => {
    const n = ++last.current;
    const r = await call<SearchResult>('POST', '/club/search', { q: query, only, sort, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    if (n === last.current) setData(r);
  }, [query, only, sort, page]);
  const { reload, failed } = useTab(load, loader);
  if (!data) return <Loading failed={failed} retry={() => void reload()} />;
  return (
    <>
      <div className="stats club-stats">
        <div className="card stat accent"><div className="k"><Icon name="heart" size={14} />Clients du Club</div><div className="v num">{data.members}</div></div>
        <div className="card stat"><div className="k"><Icon name="message" size={14} />Acceptent nos offres</div><div className="v num">{data.reachable}</div></div>
        <div className="card stat"><div className="k"><Icon name="cash" size={14} />Leurs achats</div><div className="v money">{formatDT(data.net)}</div></div>
      </div>
      <div className="toolbar">
        <div className="search" style={{ flex: '1 1 260px' }}><Icon name="search" className="lead" />
          <input name="club-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Prénom, téléphone, ville…" aria-label="Rechercher un client" autoComplete="off" /></div>
        <div className="seg" role="group" aria-label="Filtre">{(Object.keys(ONLY) as Only[]).map((k) => <button key={k} aria-pressed={only === k} onClick={() => { setOnly(k); setPage(1); }}>{ONLY[k]}</button>)}</div>
        <select className="select" style={{ width: 'auto' }} aria-label="Trier par" value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }}>
          <option value="visite">Dernière visite</option><option value="achats">Total des achats</option><option value="prenom">Prénom</option>
        </select>
        <DownloadButton disabled={!data.members} build={() => customersDoc(query, only, only === 'tous' ? null : ONLY[only])} />
        <button className="btn btn-primary" onClick={() => setOpen('new')}><Icon name="plus" size={18} />Nouveau client</button>
      </div>
      <table className="table">
        <thead><tr><th>Client</th><th className="right">Total des achats</th><th className="right">Visites</th><th>Dernière visite</th><th className="right">Points</th><th className="right">Cadeaux reçus</th><th>Accepte nos offres par</th></tr></thead>
        <tbody>
          {data.customers.map((c) => (
            <tr key={c.id} className="clickable" tabIndex={0} onClick={() => setOpen(c.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(c.id); }}>
              <td><div className="cell-title">{c.firstName}</div><div className="cell-sub num">{formatPhone(c.phone)}{c.area && ` · ${c.area}`}</div></td>
              <td className="right money"><strong>{formatDT(c.net)}</strong></td>
              <td className="right num">{c.visits}</td>
              <td>{c.lastVisitAt ? shortDate(c.lastVisitAt) : <span className="muted">—</span>}</td>
              <td className="right num">{Math.max(0, pointsOf(c.balance))}</td>
              <td className="right num">{c.rewardsUsed || <span className="muted">—</span>}</td>
              <td><ChannelBadges channels={c.channels} /></td>
            </tr>
          ))}
          {!data.customers.length && (
            <tr><td colSpan={7}><div className="empty"><Icon name="heart" size={32} /><strong>{data.members ? 'Aucun client trouvé' : 'Aucun client inscrit'}</strong>
              <span>{data.members ? 'Changez la recherche ou le filtre.' : 'Les clients s’inscrivent à la caisse avec leur prénom et leur téléphone.'}</span></div></td></tr>
          )}
        </tbody>
      </table>
      {data.total > PAGE_SIZE && <Pager page={page} pages={Math.ceil(data.total / PAGE_SIZE)} total={data.total} pageSize={PAGE_SIZE} onChange={setPage} label="clients" />}
      {open === 'new' && <CustomerForm onCancel={() => setOpen(null)} onSaved={(r) => { toast('success', `${r.customer.firstName} fait partie du Club.`); setOpen(null); void reload(); }} />}
      {typeof open === 'number' && <CustomerDetail id={open} onClose={() => { setOpen(null); void reload(); }} />}
    </>
  );
}

const DETAIL_TABS = { achats: 'Achats', points: 'Points', recompenses: 'Cadeaux', accords: 'Messages acceptés' } as const;
type DetailTab = keyof typeof DETAIL_TABS;

function CustomerDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const toast = useToast();
  const [d, setD] = useState<ClubCustomerDetail | null>(null);
  const [tab, setTab] = useState<DetailTab>('achats');
  const [mode, setMode] = useState<'view' | 'edit' | 'points' | 'erase'>('view');
  const load = useCallback(async () => {
    try {
      setD(await call<ClubCustomerDetail>('GET', `/club/customers/${id}`));
    } catch (e) {
      toast('error', errorMessage(e));
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, toast]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <Modal title="Fiche client" onClose={onClose} wide><div className="empty"><div className="spinner" />Chargement…</div></Modal>;
  const c = d.customer;
  const done = (text: string) => { toast('success', text); setMode('view'); void load(); };
  if (mode === 'edit') return <CustomerForm customer={c} onCancel={() => setMode('view')} onSaved={() => done('Fiche enregistrée.')} />;
  if (mode === 'points') return <PointsDialog customer={c} onClose={() => setMode('view')} onDone={() => done('Points corrigés.')} />;
  if (mode === 'erase') {
    return (
      <Confirm title={`Effacer la fiche de ${c.firstName} ?`} action="Effacer définitivement" onClose={() => setMode('view')}
        run={async () => { await call('DELETE', `/club/customers/${id}`); toast('success', 'Fiche effacée.'); onClose(); }}>
        Son prénom, son numéro et toutes ses coordonnées sont supprimés, avec ses points et ses cadeaux en attente. Ses tickets restent dans l’historique, sans son nom. Cette action est définitive.
      </Confirm>
    );
  }
  return (
    <Modal key="detail" title="Fiche client" wide onClose={onClose}
      footer={<><button className="btn btn-danger push-left" onClick={() => setMode('erase')}><Icon name="trash" size={18} />Effacer la fiche</button>
        <button className="btn" onClick={() => setMode('points')}>Corriger les points</button>
        <button className="btn btn-primary" onClick={() => setMode('edit')}><Icon name="edit" size={18} />Modifier</button></>}>
      <div className="spread">
        <div className="account-head"><span className="avatar">{c.firstName.slice(0, 2).toUpperCase()}</span>
          <div><strong>{c.firstName}</strong><span className="muted num">{formatPhone(c.phone)}{c.email && ` · ${c.email}`}</span></div></div>
        <ChannelBadges channels={c.channels} />
      </div>
      <p className="muted club-facts">{[`Membre depuis le ${shortDate(c.createdAt)}`, c.area, c.birthDay && `Anniversaire le ${dayMonth(c.birthDay, c.birthMonth!)}`, c.deliveryAddress && `Livraison : ${c.deliveryAddress}`].filter(Boolean).join(' · ')}</p>
      <CustomerKpis customer={c} />
      <div className="seg" role="group" aria-label="Historique" style={{ alignSelf: 'flex-start' }}>
        {(Object.keys(DETAIL_TABS) as DetailTab[]).map((t) => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{DETAIL_TABS[t]}</button>)}
      </div>
      <div className="detail-list">
        {tab === 'achats' && (d.sales.length ? <table className="table"><thead><tr><th>Ticket</th><th>Date</th><th className="right">Payé</th><th className="right">Remboursé</th><th className="right">Reste</th></tr></thead>
          <tbody>{d.sales.map((x) => <tr key={x.id}><td className="num">{x.ticketNumber}</td><td>{shortDate(x.createdAt)}</td><td className="right money">{formatDT(x.total)}</td>
            <td className="right money">{x.refunded ? `−${formatDT(x.refunded)}` : '—'}</td><td className="right money"><strong>{formatDT(x.total - x.refunded)}</strong></td></tr>)}</tbody></table>
          : <div className="empty">Aucun achat pour le moment.</div>)}
        {tab === 'points' && (d.points.length ? <table className="table"><thead><tr><th>Date</th><th>Opération</th><th>Détail</th><th className="right">Points</th></tr></thead>
          <tbody>{d.points.map((x) => <tr key={x.id}><td>{shortDate(x.createdAt)}</td><td>{POINTS_LABELS[x.kind]}</td><td className="cell-sub">{[x.ticketNumber, x.note, x.kind === 'ajustement' && x.userName].filter(Boolean).join(' · ')}</td>
            <td className="right num"><strong>{x.delta > 0 ? '+' : '−'}{(Math.abs(x.delta) / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 3 })}</strong></td></tr>)}</tbody></table>
          : <div className="empty">Aucun point pour le moment.</div>)}
        {tab === 'recompenses' && (d.rewards.length ? <table className="table"><thead><tr><th>Gagné pour</th><th>Cadeau</th><th>État</th><th>Détail</th></tr></thead>
          <tbody>{d.rewards.map((r) => <tr key={r.id}><td><div className="cell-title">{formatDT(r.threshold)} d’achats</div><div className="cell-sub">{shortDate(r.reachedAt)} · {r.ticketNumber}</div></td><td>{rewardText(r) || '—'}</td><td><RewardBadge status={r.status} /></td><td className="cell-sub">{rewardHistory(r)}</td></tr>)}</tbody></table>
          : <div className="empty">Aucun cadeau pour le moment.</div>)}
        {tab === 'accords' && (d.consents.length ? <table className="table"><thead><tr><th>Date</th><th>Canal</th><th>Décision</th><th>Texte présenté</th><th>Saisi par</th></tr></thead>
          <tbody>{d.consents.map((x) => <tr key={x.id}><td>{shortDate(x.createdAt)}</td><td>{CHANNEL_LABELS[x.channel]}</td><td><span className={`badge ${x.granted ? 'ok' : 'neutral'}`}>{x.granted ? 'Accepté' : 'Retiré'}</span></td><td className="cell-sub">{x.wording}</td><td>{x.userName}</td></tr>)}</tbody></table>
          : <div className="empty">Ce client n’a donné aucun accord : aucun message ne lui est envoyé.</div>)}
      </div>
    </Modal>
  );
}

export function Confirm({ title, action, children, run, onClose }: { title: string; action: string; children: React.ReactNode; run: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    try { await run(); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal key="confirm" title={title} onClose={onClose} locked={busy}
      footer={<><button className="btn" data-autofocus disabled={busy} onClick={onClose}>Retour</button><button className="btn btn-danger" disabled={busy} onClick={() => void go()}>{action}</button></>}>
      <p style={{ margin: 0 }}>{children}</p>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

function PointsDialog({ customer, onClose, onDone }: { customer: ClubCustomer; onClose: () => void; onDone: () => void }) {
  const [sign, setSign] = useState<1 | -1>(1);
  const [points, setPoints] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!Number(points)) return setError('Indiquez un nombre de points.');
    if (!note.trim()) return setError('Indiquez le motif.');
    setBusy(true);
    try { await call('POST', `/club/customers/${customer.id}/points`, { points: sign * Number(points), note }); onDone(); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal key="points" title={`Corriger les points de ${customer.firstName}`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer</button></>}>
      <p className="muted" style={{ margin: 0 }}>Solde actuel : {pointsOf(customer.balance)} points. Utile pour reprendre une ancienne carte de fidélité.</p>
      <div className="grid-2">
        <div className="field"><span>Correction</span><div className="seg" role="group" aria-label="Correction"><button aria-pressed={sign === 1} onClick={() => setSign(1)}>Ajouter</button><button aria-pressed={sign === -1} onClick={() => setSign(-1)}>Retirer</button></div></div>
        <label className="field"><span>Points</span><input className="input num" inputMode="numeric" name="points" value={points} data-autofocus onChange={(e) => { setPoints(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }} /></label>
      </div>
      <label className="field"><span>Motif *</span><input className="input" name="note" value={note} maxLength={120} onChange={(e) => { setNote(e.target.value); setError(''); }} /></label>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

// ---------- Récompenses ----------
const rewardHistory = (r: ClubReward) => [
  r.decidedAt && `Choisi par ${r.decidedBy} le ${shortDate(r.decidedAt)}`,
  r.proposedAt && `annoncé par ${r.proposedBy} le ${shortDate(r.proposedAt)}`,
  r.usedAt && `donné le ${shortDate(r.usedAt)}${r.usedTicket ? ` (${r.usedTicket})` : ''}`,
  r.cancelledAt && `annulé le ${shortDate(r.cancelledAt)}${r.cancelReason ? ` : ${r.cancelReason}` : ''}`,
].filter(Boolean).join(' · ');

function RewardsTab({ loader }: { loader: Loader }) {
  const toast = useToast();
  const [rewards, setRewards] = useState<ClubReward[] | null>(null);
  const [filter, setFilter] = useState<'cours' | 'utilisee' | 'annulee'>('cours');
  const [dialog, setDialog] = useState<{ kind: 'decide' | 'cancel'; reward: ClubReward } | null>(null);
  const load = useCallback(async () => setRewards((await call<{ rewards: ClubReward[] }>('GET', '/club/rewards')).rewards), []);
  const { reload, failed } = useTab(load, loader);
  if (!rewards) return <Loading failed={failed} retry={() => void reload()} />;
  const waiting = rewards.filter((r) => r.status === 'signalee');
  const list = rewards.filter((r) => (filter === 'cours' ? r.status === 'validee' || r.status === 'proposee' : r.status === filter));
  const done = (text: string) => { toast('success', text); setDialog(null); void reload(); };
  return (
    <>
      <h2 className="club-title">Cadeaux à choisir{waiting.length > 0 && ` (${waiting.length})`}</h2>
      {waiting.length ? (
        <div className="reward-grid">
          {waiting.map((r) => (
            <article key={r.id} className="card card-pad reward-card" aria-label={r.customerName}>
              <div className="row"><span className="avatar"><Icon name="gift" size={20} /></span><div><div className="cell-title">{r.customerName}</div><div className="cell-sub num">{r.customerPhone && formatPhone(r.customerPhone)}</div></div></div>
              <div><strong className="money">{formatDT(r.net)}</strong> d’achats en {r.days} jours<div className="cell-sub">Gagné le {shortDate(r.reachedAt)}</div></div>
              <div className="row"><button className="btn btn-sm" onClick={() => setDialog({ kind: 'cancel', reward: r })}>Pas de cadeau</button>
                <button className="btn btn-primary btn-sm push-right" onClick={() => setDialog({ kind: 'decide', reward: r })}><Icon name="check" size={16} />Choisir le cadeau</button></div>
            </article>
          ))}
        </div>
      ) : <div className="notice info"><Icon name="info" />Aucun cadeau à choisir. Un client apparaît ici quand il a assez acheté.</div>}
      <div className="spread club-title-row"><h2 className="club-title">Cadeaux choisis</h2>
        <div className="seg" role="group" aria-label="État">{([['cours', 'À donner'], ['utilisee', 'Donnés'], ['annulee', 'Annulés']] as const).map(([k, l]) => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}</div></div>
      <table className="table">
        <thead><tr><th>Client</th><th>Cadeau</th><th>État</th><th>Détail</th><th aria-label="Actions" /></tr></thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.id}>
              <td><div className="cell-title">{r.customerName}</div><div className="cell-sub">{formatDT(r.threshold)} d’achats</div></td>
              <td>{rewardText(r) || <span className="muted">—</span>}</td>
              <td><RewardBadge status={r.status} />{r.underThreshold && r.status !== 'utilisee' && r.status !== 'annulee' && <div className="cell-sub text-danger">À vérifier : le client a rendu des articles depuis</div>}</td>
              <td className="cell-sub">{rewardHistory(r)}</td>
              <td className="right">{(r.status === 'validee' || r.status === 'proposee') && <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn btn-sm" onClick={() => setDialog({ kind: 'decide', reward: r })}><Icon name="edit" size={16} />Modifier</button>
                <button className="btn btn-sm btn-danger" onClick={() => setDialog({ kind: 'cancel', reward: r })}>Annuler</button></div>}</td>
            </tr>
          ))}
          {!list.length && <tr><td colSpan={5}><div className="empty">Aucun cadeau ici.</div></td></tr>}
        </tbody>
      </table>
      {dialog?.kind === 'decide' && <DecideDialog reward={dialog.reward} onClose={() => setDialog(null)} onDone={() => done('C’est noté. Le cadeau s’affiche à la caisse.')} />}
      {dialog?.kind === 'cancel' && <CancelReward reward={dialog.reward} onClose={() => setDialog(null)} onDone={() => done('Cadeau annulé.')} />}
    </>
  );
}

function DecideDialog({ reward, onClose, onDone }: { reward: ClubReward; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<RewardKind>(reward.kind ?? 'montant');
  const [label, setLabel] = useState(reward.kind === 'cadeau' ? reward.label ?? '' : '');
  const [amount, setAmount] = useState<number | null>(reward.kind === 'montant' ? reward.value : null);
  const [percent, setPercent] = useState(reward.kind === 'pourcentage' ? String(reward.value) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (kind === 'cadeau' && !label.trim()) return setError('Écrivez le produit à offrir.');
    const value = kind === 'cadeau' ? null : kind === 'montant' ? amount : Number(percent) || null;
    if (kind === 'montant' && !value) return setError('Indiquez le montant de la remise.');
    if (kind === 'pourcentage' && (!value || value > 100)) return setError('Indiquez un pourcentage de 1 à 100.');
    setBusy(true);
    try { await call('PUT', `/club/rewards/${reward.id}`, { kind, label: kind === 'cadeau' ? label.trim() : 'Cadeau fidélité', value }); onDone(); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal title={`Quel cadeau pour ${reward.customerName} ?`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Retour</button><button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />Offrir ce cadeau</button></>}>
      <p className="muted" style={{ margin: 0 }}>Client fidèle : {formatDT(reward.net)} d’achats en {reward.days} jours. Quand il reçoit son cadeau, {pointsOf(reward.threshold)} points sont retirés automatiquement.</p>
      <div className="seg" role="group" aria-label="Type de cadeau" style={{ alignSelf: 'flex-start' }}>
        {(Object.keys(REWARD_KIND_LABELS) as RewardKind[]).map((k) => <button key={k} aria-pressed={kind === k} onClick={() => { setKind(k); setError(''); }}>{REWARD_KIND_LABELS[k]}</button>)}
      </div>
      {kind === 'montant' && <div className="quick-gifts" role="group" aria-label="Montants rapides">{[5, 10, 15, 20].map((n) => <button key={n} className="btn" aria-pressed={amount === n * 1000} onClick={() => { setAmount(n * 1000); setError(''); }}>{n} DT</button>)}</div>}
      {kind === 'montant' && <label className="field"><span>Ou un autre montant (DT)</span><MoneyInput value={amount} onChange={(v) => { setAmount(v); setError(''); }} data-autofocus /></label>}
      {kind === 'pourcentage' && <label className="field"><span>Remise (%)</span><input className="input num" name="percent" inputMode="numeric" value={percent} onChange={(e) => { setPercent(e.target.value.replace(/\D/g, '').slice(0, 3)); setError(''); }} /></label>}
      {kind === 'cadeau' && <label className="field"><span>Quel produit ?</span>
        <input className="input" name="reward-label" value={label} maxLength={80} placeholder="Exemple : pot de miel 250 g" onChange={(e) => { setLabel(e.target.value); setError(''); }} /></label>}
      {kind === 'cadeau' && <span className="field-hint">Le produit n’est pas retiré du stock automatiquement.</span>}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

function CancelReward({ reward, onClose, onDone }: { reward: ClubReward; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!reason.trim()) return setError('Indiquez le motif.');
    setBusy(true);
    try { await call('POST', `/club/rewards/${reward.id}/cancel`, { reason }); onDone(); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal title={`Pas de cadeau pour ${reward.customerName} ?`} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Retour</button><button className="btn btn-danger" disabled={busy} onClick={() => void save()}>Confirmer</button></>}>
      <p style={{ margin: 0 }}>Le cadeau est annulé et ne reviendra pas pour ces achats.</p>
      <label className="field"><span>Motif *</span><input className="input" name="cancel-reason" value={reason} maxLength={120} data-autofocus onChange={(e) => { setReason(e.target.value); setError(''); }} /></label>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

// ---------- Anniversaires ----------
/** Un clic : le message part par WhatsApp, SMS ou email, selon le choix du client. */
function WishButton({ b, busy, wish, small }: { b: BirthdayRow; busy: number | null; wish: (b: BirthdayRow) => void; small?: boolean }) {
  return (
    <button className={`btn btn-primary ${small ? 'btn-sm' : ''}`} disabled={busy !== null} title={b.channel ? `Envoyer par ${CHANNEL_LABELS[b.channel]}` : undefined} onClick={() => wish(b)}>
      <Icon name="send" size={small ? 16 : 18} />{busy === b.customerId ? 'Envoi…' : b.status === 'echec' ? 'Renvoyer' : b.status === 'envoi' ? 'Vérifier' : 'Souhaiter'}</button>
  );
}
const inDaysText = (n: number) => (n === 0 ? 'Aujourd’hui' : n === 1 ? 'Demain' : n > 0 ? `Dans ${n} jours` : `Il y a ${-n} jour${n < -1 ? 's' : ''}`);

function BirthdaysTab({ loader }: { loader: Loader }) {
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState<BirthdayRow[] | null>(null);
  const [preview, setPreview] = useState<BirthdayRow | null>(null);
  const load = useCallback(async () => setRows((await call<{ birthdays: BirthdayRow[] }>('GET', `/club/birthdays?days=${days}`)).birthdays), [days]);
  const { reload, failed } = useTab(load, loader);
  const { wish, busy, dialogs } = useWish(() => void reload());
  if (!rows) return <Loading failed={failed} retry={() => void reload()} />;
  return (
    <>
      <div className="toolbar"><div className="seg" role="group" aria-label="Période">{[7, 30, 90].map((n) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} jours</button>)}</div>
        <span className="muted">Le jour de l’anniversaire, cliquez sur « Souhaiter » : le message part tout seul.</span></div>
      <table className="table">
        <thead><tr><th>Client</th><th>Anniversaire</th><th>Message</th><th aria-label="Actions" /></tr></thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.customerId}>
              <td><div className="cell-title">{b.firstName}</div><div className="cell-sub num">{formatPhone(b.phone)}</div></td>
              <td><strong>{inDaysText(b.inDays)}</strong><div className="cell-sub">{dayMonth(Number(b.date.slice(8)), Number(b.date.slice(5, 7)))}</div></td>
              <td>{b.status === 'envoye' ? <span className="badge ok"><Icon name="check" size={12} />Envoyé</span> : b.status === 'ignore' ? <span className="badge neutral">Écarté</span> : b.status === 'echec' || b.status === 'envoi' ? <><span className="badge low">{b.status === 'envoi' ? 'À vérifier' : 'Pas envoyé'}</span><div className="cell-sub text-danger">{b.error}</div></> : b.channel ? <span className="badge info">{CHANNEL_LABELS[b.channel]}</span> : <span className="badge neutral">N’accepte pas nos messages</span>}</td>
              <td className="right">{b.channel && b.status !== 'envoye' && b.status !== 'ignore' && <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn btn-sm" onClick={() => setPreview(b)}>Aperçu</button>
                {b.inDays <= 0 && <WishButton b={b} busy={busy} wish={wish} small />}</div>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4}><div className="empty"><Icon name="gift" size={32} /><strong>Aucun anniversaire dans les {days} prochains jours</strong></div></td></tr>}
        </tbody>
      </table>
      {preview && <Modal title={`Message pour ${preview.firstName}`} onClose={() => setPreview(null)} footer={<button className="btn btn-primary" onClick={() => setPreview(null)}>Fermer</button>}><div className="bubble">{preview.text}</div></Modal>}
      {dialogs}
    </>
  );
}

// ---------- Réglages ----------
function SettingsTab({ loader }: { loader: Loader }) {
  const toast = useToast();
  const { settings: shop } = useSession();
  const [tiers, setTiers] = useState<ClubTier[] | null>(null);
  const [f, setF] = useState<ClubSettings | null>(null);
  const [saved, setSaved] = useState<ClubSettings | null>(null);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const [tier, setTier] = useState<ClubTier | 'new' | null>(null);
  const [removing, setRemoving] = useState<ClubTier | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const [s, t] = await Promise.all([call<{ settings: ClubSettings }>('GET', '/club/settings'), call<{ tiers: ClubTier[] }>('GET', '/club/tiers')]);
    setTiers(t.tiers);
    // Une saisie en cours n'est jamais remplacée par une mise à jour venue d'un autre poste.
    if (!dirtyRef.current) { setF(s.settings); setSaved(s.settings); }
  }, []);
  const { reload, failed } = useTab(load, loader);
  if (!f || !tiers) return <Loading failed={failed} retry={() => void reload()} />;
  const set = (patch: Partial<ClubSettings>) => { setError(''); setF({ ...f, ...patch }); };
  const save = async () => {
    if (!f.pointsBlock || !f.pointsValue) return setError('Indiquez les deux montants des points.');
    setBusy(true);
    try {
      const r = await call<{ settings: ClubSettings }>('PUT', '/club/settings', f);
      setF(r.settings); setSaved(r.settings);
      toast('success', 'Réglages du Club enregistrés.');
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <><MessagingCard />
    <div className="settings-grid">
      <section className="card card-pad stack">
        <div><h2>Points</h2><span className="muted">1 DT dépensé = 1 point.</span></div>
        <div className="grid-2">
          <label className="field"><span>Quand le client achète pour (DT)</span><MoneyInput value={f.pointsBlock || null} onChange={(v) => set({ pointsBlock: v ?? 0 })} /></label>
          <label className="field"><span>Il gagne une remise de (DT)</span><MoneyInput value={f.pointsValue || null} onChange={(v) => set({ pointsValue: v ?? 0 })} /></label>
        </div>
        <div><h2>Messages</h2></div>
        <label className="field"><span>Message d’anniversaire</span><textarea className="textarea" rows={4} name="birthdayMessage" maxLength={1000} value={f.birthdayMessage} onChange={(e) => set({ birthdayMessage: e.target.value })} />
          <span className="field-hint">{'{prenom}'}, {'{boutique}'} et {'{telephone}'} sont remplacés automatiquement.</span></label>
        <label className="field"><span>Phrase de désinscription, ajoutée à chaque message</span><input className="input" name="optOutText" maxLength={160} value={f.optOutText} onChange={(e) => set({ optOutText: e.target.value })} /></label>
        <div><div className="form-title">Aperçu</div><div className="bubble">{renderMessage(f.birthdayMessage, { firstName: 'Amira', shopName: shop.shopName, phone: shop.phone, optOut: f.optOutText })}</div></div>
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        <button className="btn btn-primary" disabled={busy || !dirty} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer les réglages</button>
      </section>
      <section className="card card-pad stack">
        <div className="spread"><div><h2>Cadeaux des clients fidèles</h2><span className="muted">L’application vous prévient, puis vous choisissez le cadeau. Les points sont retirés quand le client le reçoit.</span></div>
          <button className="btn btn-sm" onClick={() => setTier('new')}><Icon name="plus" size={16} />Ajouter</button></div>
        {tiers.map((t) => (
          <div key={t.id} className="tier-row">
            <div><div className="cell-title">Un cadeau pour {formatDT(t.threshold)} d’achats {!t.active && <span className="badge neutral">Désactivé</span>}</div>
              <div className="cell-sub">En {t.days} jours · {t.repeatable ? 'plusieurs fois par client' : 'une seule fois par client'}{t.rewardsCount > 0 && ` · gagné ${t.rewardsCount} fois`}</div></div>
            <div className="row"><button className="btn btn-sm btn-icon" aria-label={`Modifier ${t.name}`} onClick={() => setTier(t)}><Icon name="edit" size={16} /></button>
              {t.rewardsCount === 0 && <button className="btn btn-sm btn-icon btn-danger" aria-label={`Supprimer ${t.name}`} onClick={() => setRemoving(t)}><Icon name="trash" size={16} /></button>}</div>
          </div>
        ))}
        {!tiers.length && <div className="empty">Aucune règle : les clients ne gagnent pas de cadeau.</div>}
      </section>
      {tier && <TierDialog tier={tier === 'new' ? null : tier} onClose={() => setTier(null)} onDone={(l) => { setTiers(l); setTier(null); toast('success', 'Règle enregistrée.'); }} />}
      {removing && <Confirm title="Supprimer cette règle ?" action="Supprimer" onClose={() => setRemoving(null)}
        run={async () => { setTiers((await call<{ tiers: ClubTier[] }>('DELETE', `/club/tiers/${removing.id}`)).tiers); setRemoving(null); }}>Les clients ne gagneront plus ce cadeau.</Confirm>}
    </div></>
  );
}

function TierDialog({ tier, onClose, onDone }: { tier: ClubTier | null; onClose: () => void; onDone: (tiers: ClubTier[]) => void }) {
  const [threshold, setThreshold] = useState<number | null>(tier?.threshold ?? null);
  const [days, setDays] = useState(String(tier?.days ?? 90));
  const [repeatable, setRepeatable] = useState(tier?.repeatable ?? false);
  const [active, setActive] = useState(tier?.active ?? true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!threshold || !Number(days)) return setError('Indiquez le montant et le nombre de jours.');
    const name = tier?.threshold === threshold ? tier.name : `Palier ${formatDT(threshold)}`;
    setBusy(true);
    try { onDone((await call<{ tiers: ClubTier[] }>(tier ? 'PUT' : 'POST', tier ? `/club/tiers/${tier.id}` : '/club/tiers', { name, threshold, days: Number(days), repeatable, active })).tiers); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal title={tier ? 'Modifier la règle' : 'Nouvelle règle de cadeau'} onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer</button></>}>
      <div className="grid-2">
        <label className="field"><span>Quand le client achète pour (DT)</span><MoneyInput data-autofocus value={threshold} onChange={(v) => { setThreshold(v); setError(''); }} /></label>
        <label className="field"><span>En combien de jours</span><input className="input num" name="tier-days" inputMode="numeric" value={days} onChange={(e) => { setDays(e.target.value.replace(/\D/g, '').slice(0, 3)); setError(''); }} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={repeatable} onChange={(e) => setRepeatable(e.target.checked)} /><span>Le client peut gagner ce cadeau plusieurs fois</span></label>
      <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>Actif</span></label>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
