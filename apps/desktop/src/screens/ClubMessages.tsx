import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CAMPAIGN_STATUS_LABELS, CHANNEL_LABELS, CHANNELS, formatPhone, leftToSend, MESSAGE_STATUS_LABELS, OCCASION_LABELS, OCCASION_TEMPLATES, OCCASIONS, renderMessage,
  type AudienceMember, type Campaign, type CampaignMessage, type CampaignStatus, type Channel, type ClubSettings, type MessageStatus, type Occasion, type SendOutcome,
} from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { call, errorMessage } from '../lib/api';
import { Confirm, Loading, useTab, type Loader } from './Club';
import { DoubtDialog, SendAll } from './ClubSending';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date());
/** Jour AAAA-MM-JJ → affichage, sans décalage de fuseau. */
const dateOnly = (d: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', dateStyle: 'long' }).format(new Date(`${d}T00:00:00Z`));
const CAMPAIGN_BADGE: Record<CampaignStatus, string> = { brouillon: 'neutral', validee: 'info', terminee: 'ok', annulee: 'neutral' };
const MESSAGE_BADGE: Record<MessageStatus, string> = { prevu: 'info', envoi: 'low', envoye: 'ok', echec: 'low', ignore: 'neutral', desinscrit: 'low' };
/** À traiter : affichés avant les messages déjà partis. */
const FIRST: MessageStatus[] = ['echec', 'envoi', 'prevu'];
/** « [nom du produit] » : partie du modèle pas encore complétée. */
const blankIn = (body: string) => /\[[^\]]+\]/.exec(body)?.[0] ?? null;

type Dialog = { kind: 'flow'; campaign: Campaign | null; review?: boolean } | { kind: 'follow' | 'cancel' | 'delete'; campaign: Campaign; start?: boolean };

/** Du texte à l'envoi, sans quitter la fenêtre : écrire, choisir les clients, envoyer. */
export function CampaignFlow({ campaign, review, onClose }: { campaign: Campaign | null; review?: boolean; onClose: () => void }) {
  const toast = useToast();
  const [c, setC] = useState(campaign);
  const [step, setStep] = useState<'write' | 'people' | 'send'>(review ? 'people' : 'write');
  if (step === 'write' || !c) return <CampaignForm key="write" campaign={c} onClose={onClose} onSaved={(x) => { setC(x); setStep('people'); }} />;
  if (step === 'people') {
    return <ReviewDialog key="people" campaign={c} onClose={onClose} onEdit={() => setStep('write')}
      onDone={(x) => { if (x.sendOn <= today()) { setC(x); setStep('send'); } else { toast('success', `C’est prêt. L’application vous rappellera de l’envoyer le ${dateOnly(x.sendOn)}.`); onClose(); } }} />;
  }
  return <FollowDialog key="send" campaign={c} start onClose={onClose} />;
}

export function CampaignsTab({ loader }: { loader: Loader }) {
  const toast = useToast();
  const [list, setList] = useState<Campaign[] | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const load = useCallback(async () => setList((await call<{ campaigns: Campaign[] }>('GET', '/club/campaigns')).campaigns), []);
  const { reload, failed } = useTab(load, loader);
  if (!list) return <Loading failed={failed} retry={() => void reload()} />;
  const close = () => { setDialog(null); void reload(); };
  return (
    <>
      <div className="toolbar">
        <span className="muted" style={{ flex: '1 1 300px' }}>Écrivez à vos clients : nouveau produit, offre, fêtes. Seuls ceux qui ont dit oui sont contactés.</span>
        <button className="btn btn-primary" onClick={() => setDialog({ kind: 'flow', campaign: null })}><Icon name="plus" size={18} />Nouveau message</button>
      </div>
      <table className="table">
        <thead><tr><th>Message</th><th>Jour d’envoi</th><th>État</th><th className="right">Envoyés</th><th aria-label="Actions" /></tr></thead>
        <tbody>
          {list.map((c) => {
            const left = leftToSend(c.counts);
            const total = left + c.counts.envoye + c.counts.ignore + c.counts.desinscrit;
            const due = c.status === 'validee' && c.sendOn <= today();
            return (
              <tr key={c.id}>
                <td><div className="cell-title">{c.name}</div><div className="cell-sub">{OCCASION_LABELS[c.occasion]}</div></td>
                <td>{dateOnly(c.sendOn)}</td>
                <td>{due ? <span className="badge low"><Icon name="message" size={12} />{c.counts.prevu ? 'À envoyer' : 'Pas envoyé'}</span> : <span className={`badge ${CAMPAIGN_BADGE[c.status]}`}>{CAMPAIGN_STATUS_LABELS[c.status]}</span>}</td>
                <td className="right num">{total ? `${c.counts.envoye} / ${total}` : '—'}</td>
                <td className="right"><div className="row" style={{ justifyContent: 'flex-end' }}>
                  {(c.status === 'brouillon' || (c.status === 'validee' && !c.counts.envoye && !c.counts.envoi)) && <button className="btn btn-sm btn-icon" aria-label={`Modifier ${c.name}`} title="Modifier" onClick={() => setDialog({ kind: 'flow', campaign: c })}><Icon name="edit" size={16} /></button>}
                  {c.status === 'brouillon' && <button className="btn btn-sm btn-icon btn-danger" aria-label={`Supprimer ${c.name}`} title="Supprimer" onClick={() => setDialog({ kind: 'delete', campaign: c })}><Icon name="trash" size={16} /></button>}
                  {c.status === 'validee' && <button className="btn btn-sm btn-danger" onClick={() => setDialog({ kind: 'cancel', campaign: c })}>Annuler</button>}
                  {c.status === 'brouillon'
                    ? <button className="btn btn-sm btn-primary" onClick={() => setDialog({ kind: 'flow', campaign: c, review: true })}>Continuer</button>
                    : <button className={`btn btn-sm ${due ? 'btn-primary' : ''}`} onClick={() => setDialog({ kind: 'follow', campaign: c, start: due && c.counts.prevu > 0 })}>{due && c.counts.prevu > 0 ? 'Envoyer' : 'Voir'}</button>}
                </div></td>
              </tr>
            );
          })}
          {!list.length && <tr><td colSpan={5}><div className="empty"><Icon name="message" size={32} /><strong>Aucun message pour le moment</strong><span>Cliquez sur « Nouveau message » : le texte est déjà préparé.</span></div></td></tr>}
        </tbody>
      </table>
      {dialog?.kind === 'flow' && <CampaignFlow campaign={dialog.campaign} review={dialog.review} onClose={close} />}
      {dialog?.kind === 'follow' && <FollowDialog campaign={dialog.campaign} start={dialog.start} onClose={close} />}
      {dialog?.kind === 'cancel' && <Confirm title={`Annuler « ${dialog.campaign.name} » ?`} action="Annuler le message" onClose={() => setDialog(null)}
        run={async () => { await call('POST', `/club/campaigns/${dialog.campaign.id}/cancel`, {}); toast('success', 'Message annulé.'); close(); }}>Les messages pas encore envoyés ne partiront pas.</Confirm>}
      {dialog?.kind === 'delete' && <Confirm title={`Supprimer « ${dialog.campaign.name} » ?`} action="Supprimer" onClose={() => setDialog(null)}
        run={async () => { await call('DELETE', `/club/campaigns/${dialog.campaign.id}`); toast('success', 'Brouillon supprimé.'); close(); }}>Ce brouillon sera supprimé.</Confirm>}
    </>
  );
}

/** Parties du modèle à compléter : une case simple par partie, au lieu de corriger le texte. */
const BLANKS: Record<string, { label: string; placeholder?: string; date?: boolean }> = {
  '[nom du produit]': { label: 'Quel produit ?', placeholder: 'Exemple : huile d’olive au citron' },
  '[votre offre]': { label: 'Quelle offre ?', placeholder: 'Exemple : −20 % sur les confitures' },
  '[date]': { label: 'Jusqu’à quand ?', date: true },
};

function CampaignForm({ campaign, onClose, onSaved }: { campaign: Campaign | null; onClose: () => void; onSaved: (c: Campaign) => void }) {
  const { settings: shop } = useSession();
  const [f, setF] = useState({
    name: campaign?.name ?? '', occasion: campaign?.occasion ?? 'nouveaute' as Occasion, channels: campaign?.channels ?? [...CHANNELS] as Channel[],
    subject: campaign?.subject ?? `Des nouvelles de ${shop.shopName}`, body: campaign?.body ?? OCCASION_TEMPLATES.nouveaute, sendOn: campaign?.sendOn ?? today(),
  });
  const [later, setLater] = useState(f.sendOn > today());
  const [more, setMore] = useState(false);
  const [optOut, setOptOut] = useState('');
  const [fills, setFills] = useState<Record<string, string>>({});
  const blanks = Object.keys(BLANKS).filter((b) => f.body.includes(b));
  const body = blanks.reduce((t, b) => { const v = fills[b]?.trim(); return v ? t.replaceAll(b, () => (BLANKS[b]!.date ? dateOnly(v) : v)) : t; }, f.body);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { call<{ settings: ClubSettings }>('GET', '/club/settings').then((r) => setOptOut(r.settings.optOutText), () => undefined); }, []);
  const set = (patch: Partial<typeof f>) => { setError(''); setF((x) => ({ ...x, ...patch })); };
  // Le modèle suit l'occasion tant que le texte n'a pas été écrit à la main.
  const pickOccasion = (occasion: Occasion) => set({ occasion, ...(!f.body.trim() || f.body === OCCASION_TEMPLATES[f.occasion] ? { body: OCCASION_TEMPLATES[occasion] } : {}) });
  const save = async () => {
    if (!f.channels.length) return setError('Choisissez au moins un canal.');
    if (f.channels.includes('email') && !f.subject.trim()) return setError('Indiquez l’objet de l’email.');
    if (!f.body.trim()) return setError('Écrivez le message.');
    const missing = blanks.find((b) => !fills[b]?.trim());
    if (missing) {
      document.querySelector<HTMLInputElement>(`[name="blank-${blanks.indexOf(missing)}"]`)?.focus();
      return setError(`Remplissez la case « ${BLANKS[missing]!.label} »`);
    }
    if (blankIn(body)) return setError(`Dans le message, remplacez ${blankIn(body)} par votre texte.`);
    if (!f.sendOn || f.sendOn < today()) return setError('Choisissez une date à partir d’aujourd’hui.');
    setBusy(true);
    try {
      onSaved((await call<{ campaign: Campaign }>(campaign ? 'PUT' : 'POST', campaign ? `/club/campaigns/${campaign.id}` : '/club/campaigns', { ...f, body, name: f.name.trim() || OCCASION_LABELS[f.occasion], subject: f.channels.includes('email') ? f.subject : null })).campaign);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal title="1. Écrire le message" wide onClose={onClose} locked={busy}
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={() => void save()}>Choisir les clients<Icon name="arrowRight" size={18} /></button></>}>
      {campaign?.status === 'validee' && <div className="notice warning"><Icon name="alert" />Après ce changement, il faudra choisir à nouveau les clients.</div>}
      <div className="campaign-form">
        <div className="stack">
          <div className="field"><span>C’est pour quoi ?</span><div className="chips" role="group" aria-label="Occasion">{OCCASIONS.map((o) => <button key={o} className="chip" aria-pressed={f.occasion === o} onClick={() => pickOccasion(o)}>{OCCASION_LABELS[o]}</button>)}</div></div>
          {blanks.map((b, i) => <label key={b} className="field"><span>{BLANKS[b]!.label}</span><input className="input" name={`blank-${i}`} type={BLANKS[b]!.date ? 'date' : 'text'} min={BLANKS[b]!.date ? today() : undefined} maxLength={120} placeholder={BLANKS[b]!.placeholder} value={fills[b] ?? ''} onChange={(e) => { setError(''); setFills((x) => ({ ...x, [b]: e.target.value })); }} /></label>)}
          <label className="field"><span>Votre message</span><textarea className="textarea" name="body" rows={5} maxLength={1000} value={f.body} onChange={(e) => set({ body: e.target.value })} /></label>
          <span className="field-hint">{blanks.length ? 'Le texte est déjà écrit : remplissez seulement les cases au-dessus.' : 'Le prénom du client s’ajoute tout seul.'}</span>
          <div className="field"><span>Quand l’envoyer ?</span><div className="row" style={{ flexWrap: 'wrap' }}>
            <div className="seg" role="group" aria-label="Quand l’envoyer"><button aria-pressed={!later} onClick={() => { setLater(false); set({ sendOn: today() }); }}>Aujourd’hui</button><button aria-pressed={later} onClick={() => setLater(true)}>Un autre jour</button></div>
            {later && <input className="input num" style={{ width: 'auto' }} type="date" name="sendOn" aria-label="Jour d’envoi" min={today()} value={f.sendOn} onChange={(e) => set({ sendOn: e.target.value })} />}</div></div>
          {!more ? <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setMore(true)}>Plus d’options</button> : <>
            <label className="field"><span>Nom dans votre liste</span><input className="input" name="campaign-name" value={f.name} maxLength={80} placeholder={OCCASION_LABELS[f.occasion]} onChange={(e) => set({ name: e.target.value })} /></label>
            <div className="field"><span>Envoyer par</span><div className="row" style={{ flexWrap: 'wrap', gap: 18 }}>
              {CHANNELS.map((c) => <label key={c} className="check"><input type="checkbox" name={`channel-${c}`} checked={f.channels.includes(c)} onChange={(e) => set({ channels: e.target.checked ? [...f.channels, c] : f.channels.filter((x) => x !== c) })} /><span>{CHANNEL_LABELS[c]}</span></label>)}</div></div>
            <span className="field-hint">Un seul message par client : WhatsApp, sinon SMS, sinon email.</span>
            {f.channels.includes('email') && <label className="field"><span>Titre de l’email</span><input className="input" name="subject" value={f.subject} maxLength={120} onChange={(e) => set({ subject: e.target.value })} /></label>}</>}
        </div>
        <div className="stack"><div className="form-title">Le client va lire</div><div className="bubble">{renderMessage(body, { firstName: 'Amira', shopName: shop.shopName, phone: shop.phone, optOut })}</div></div>
      </div>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

/** Dernière étape avant l'envoi : message réel et choix des destinataires. */
function ReviewDialog({ campaign, onClose, onEdit, onDone }: { campaign: Campaign; onClose: () => void; onEdit: (c: Campaign) => void; onDone: (c: Campaign) => void }) {
  const [people, setPeople] = useState<AudienceMember[] | null>(null);
  const [off, setOff] = useState<Set<number>>(new Set());
  const [q, setQ] = useState('');
  const [shown, setShown] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { call<{ audience: AudienceMember[] }>('GET', `/club/campaigns/${campaign.id}/audience`).then((r) => setPeople(r.audience), (e) => { setPeople([]); setError(errorMessage(e)); }); }, [campaign.id]);
  const visible = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (people ?? []).filter((p) => !t || `${p.firstName} ${p.phone} ${formatPhone(p.phone)} ${p.area ?? ''}`.toLowerCase().includes(t));
  }, [people, q]);
  const chosen = (people ?? []).filter((p) => !off.has(p.customerId));
  const allOn = visible.length > 0 && visible.every((p) => !off.has(p.customerId));
  const toggle = (ids: number[], on: boolean) => setOff((s) => { const n = new Set(s); for (const id of ids) if (on) n.delete(id); else n.add(id); return n; });
  const sample = people?.find((p) => p.customerId === shown) ?? chosen[0];
  const blank = blankIn(campaign.body);
  const validate = async () => {
    setBusy(true);
    try { onDone((await call<{ campaign: Campaign }>('POST', `/club/campaigns/${campaign.id}/validate`, { customerIds: chosen.map((p) => p.customerId) })).campaign); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal title="2. Choisir les clients" wide onClose={onClose} locked={busy}
      footer={<><button className="btn push-left" onClick={() => onEdit(campaign)}><Icon name="edit" size={18} />Changer le texte</button><button className="btn" onClick={onClose}>Finir plus tard</button>
        <button className="btn btn-primary" disabled={busy || !chosen.length || !!blank} onClick={() => void validate()}><Icon name={campaign.sendOn <= today() ? 'send' : 'check'} size={18} />{campaign.sendOn <= today() ? 'Envoyer à' : 'Préparer pour'} {chosen.length} client{chosen.length > 1 ? 's' : ''}</button></>}>
      {blank && <div className="notice warning"><Icon name="alert" /><div>Le message contient encore <strong style={{ display: 'inline' }}>{blank}</strong>. Remplacez-le par votre texte.</div></div>}
      {!people ? <div className="empty"><div className="spinner" />Chargement…</div> : !people.length ? (
        <div className="empty"><Icon name="users" size={32} /><strong>Aucun client à contacter</strong><span>Aucun client n’a encore accepté de recevoir vos offres.</span></div>
      ) : (
        <div className="campaign-form">
          <div className="stack">
            <div className="search"><Icon name="search" className="lead" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Prénom, téléphone, ville…" aria-label="Rechercher un destinataire" /></div>
            <div className="spread"><strong className="num" role="status">{chosen.length} client{chosen.length > 1 ? 's' : ''} choisi{chosen.length > 1 ? 's' : ''} sur {people.length}</strong>
              <button className="btn btn-sm" onClick={() => toggle(visible.map((p) => p.customerId), !allOn)}><Icon name={allOn ? 'x' : 'check'} size={16} />{allOn ? 'Décocher tout' : 'Choisir tout'}</button></div>
            <ul className="audience">
              {visible.map((p) => (
                <li key={p.customerId} data-on={sample?.customerId === p.customerId || undefined}>
                  <label className="check"><input type="checkbox" aria-label={`Envoyer à ${p.firstName}`} checked={!off.has(p.customerId)} onChange={(e) => toggle([p.customerId], e.target.checked)} /></label>
                  <button onClick={() => setShown(p.customerId)} title="Voir son message"><span><strong>{p.firstName}</strong><small className="num">{formatPhone(p.phone)}{p.area && ` · ${p.area}`}</small></span><span className="badge info">{CHANNEL_LABELS[p.channel]}</span></button>
                </li>
              ))}
              {!visible.length && <li className="muted">Aucun résultat.</li>}
            </ul>
          </div>
          <div className="stack"><div className="form-title">{sample ? `Message pour ${sample.firstName}` : 'Aperçu'}</div>{sample && <div className="bubble">{sample.channel === 'email' && campaign.subject && <strong>{campaign.subject}{'\n\n'}</strong>}{sample.text}</div>}
            <span className="field-hint">Seuls les clients qui ont dit oui sont dans la liste.</span></div>
        </div>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

export function FollowDialog({ campaign, start, onClose }: { campaign: Campaign; start?: boolean; onClose: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<{ campaign: Campaign; messages: CampaignMessage[] } | null>(null);
  const [sending, setSending] = useState(!!start);
  const load = useCallback(() => call<{ campaign: Campaign; messages: CampaignMessage[] }>('GET', `/club/campaigns/${campaign.id}/messages`).then(setData, (e) => toast('error', errorMessage(e))), [campaign.id, toast]);
  useEffect(() => { void load(); }, [load]);
  const [doubt, setDoubt] = useState<CampaignMessage | null>(null);
  const waiting = data?.messages.filter((m) => m.status === 'prevu' || m.status === 'echec') ?? [];
  const c = data?.campaign ?? campaign;
  const due = c.status === 'validee' && c.sendOn <= today();
  if (sending && due && waiting.length) return <SendAll queue={waiting} onClose={() => { setSending(false); void load(); }} />;
  const act = async (path: string, body: object, done: string) => {
    try {
      const r = await call<{ result?: SendOutcome }>('POST', path, body);
      if (r.result && 'error' in r.result) toast('error', r.result.error, 10_000); else toast('success', done);
    } catch (e) { toast('error', errorMessage(e)); }
    void load();
  };
  if (doubt) return <DoubtDialog firstName={doubt.firstName} messageId={doubt.id} onClose={() => { setDoubt(null); void load(); }} onResend={() => { setDoubt(null); void act(`/club/messages/${doubt.id}/send`, { again: true }, `Message envoyé à ${doubt.firstName}.`); }} />;
  return (
    <Modal title={c.name} wide onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Fermer</button>{due && waiting.length > 0 && <button className="btn btn-primary" onClick={() => setSending(true)}><Icon name="send" size={18} />Envoyer à {waiting.length} client{waiting.length > 1 ? 's' : ''}</button>}</>}>
      {c.status === 'validee' && !due && <div className="notice info"><Icon name="clock" />Programmé pour le {dateOnly(c.sendOn)}. Un rappel s’affichera sur le menu Club ce jour-là.</div>}
      {!data ? <div className="empty"><div className="spinner" />Chargement…</div> : (
        <div className="detail-list"><table className="table"><thead><tr><th>Client</th><th>Canal</th><th>État</th><th>Envoyé par</th><th aria-label="Actions" /></tr></thead>
          <tbody>{[...data.messages].sort((x, y) => Number(FIRST.includes(y.status)) - Number(FIRST.includes(x.status))).map((m) => <tr key={m.id}><td><div className="cell-title">{m.firstName}</div><div className="cell-sub num" style={{ whiteSpace: 'nowrap' }}>{m.phone && formatPhone(m.phone)}</div></td><td>{CHANNEL_LABELS[m.channel]}</td>
            <td><span className={`badge ${MESSAGE_BADGE[m.status]}`}>{MESSAGE_STATUS_LABELS[m.status]}</span>{m.error && <div className="cell-sub text-danger">{m.error}</div>}</td><td className="cell-sub">{m.status === 'envoye' && m.sentBy}</td>
            <td className="right">{due && m.status === 'envoi' && <button className="btn btn-sm" onClick={() => setDoubt(m)}>Vérifier</button>}
              {due && m.status === 'echec' && <button className="btn btn-sm" aria-label={`Ne pas envoyer à ${m.firstName}`} onClick={() => void act(`/club/messages/${m.id}/mark`, { status: 'ignore' }, `${m.firstName} ne sera pas contacté.`)}>Ne pas envoyer</button>}</td></tr>)}</tbody></table></div>
      )}
    </Modal>
  );
}
