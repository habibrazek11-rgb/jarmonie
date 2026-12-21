import { useEffect, useRef, useState } from 'react';
import {
  CHANNEL_LABELS, CHANNELS, formatPhone, messageLink,
  type BirthdayRow, type Channel, type MessagingStatus, type OutgoingMessage, type SendOutcome,
} from '@jarmonie/shared';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { call, errorMessage } from '../lib/api';

export interface QueuedMessage { id: number; firstName: string; channel: Channel; text: string }

const sendMessage = async (path: string, again = false) => (await call<{ result: SendOutcome }>('POST', path, { again })).result;

// ---------- Tous les clients d'un coup ----------
/** Messages envoyés en même temps : assez pour aller vite, sans dépasser les limites des services d'envoi. */
const AT_ONCE = 3;

/** Envoie toute la liste, sans autre clic. Interrompu : les clients restants attendent dans « À faire ». */
export function SendAll({ queue: initial, onClose }: { queue: QueuedMessage[]; onClose: () => void }) {
  const [queue] = useState(initial); // liste figée au départ
  const [sent, setSent] = useState(0);
  const [failed, setFailed] = useState<{ firstName: string; error: string }[]>([]);
  const [manual, setManual] = useState<QueuedMessage[]>([]);
  const [halt, setHalt] = useState('');
  const [over, setOver] = useState(false);
  const [byHand, setByHand] = useState(false);
  const stop = useRef(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let next = 0;
    const worker = async () => {
      while (!stop.current && next < queue.length) {
        const m = queue[next++]!;
        try {
          const r = await sendMessage(`/club/messages/${m.id}/send`);
          if (r.status === 'envoye') setSent((n) => n + 1);
          else if (r.status === 'manual') setManual((l) => [...l, m]);
          else {
            setFailed((l) => [...l, { firstName: m.firstName, error: r.error }]);
            // Compte refusé, crédit épuisé : inutile d'essayer les clients suivants.
            if (r.stop) { stop.current = true; setHalt(r.error); }
          }
        } catch (e) {
          setFailed((l) => [...l, { firstName: m.firstName, error: errorMessage(e) }]);
          if ((e as { isNetwork?: boolean }).isNetwork) { stop.current = true; setHalt(errorMessage(e)); }
        }
      }
    };
    void Promise.all(Array.from({ length: AT_ONCE }, worker)).then(() => setOver(true));
  }, [queue]);

  if (over && byHand) return <SendDialog queue={manual} onClose={onClose} />;
  // Aucun canal activé pour ces clients : directement l'envoi à la main.
  if (over && manual.length === queue.length) return <SendDialog queue={manual} onClose={onClose} />;
  const done = sent + failed.length + manual.length;
  const left = queue.length - done;
  return (
    <Modal key="send-all" title={over ? 'Envoi terminé' : '3. Envoi en cours…'} onClose={onClose} locked={!over}
      footer={over
        ? <>{manual.length > 0 && <button className="btn" onClick={() => setByHand(true)}>Envoyer moi-même ({manual.length})</button>}<button className="btn btn-primary" data-autofocus onClick={onClose}><Icon name="check" size={18} />Fermer</button></>
        : <button className="btn" onClick={() => { stop.current = true; }}>Arrêter</button>}>
      <div className="send-count" role="status"><strong className="num">{sent}<small> / {queue.length}</small></strong><span>message{sent > 1 ? 's' : ''} envoyé{sent > 1 ? 's' : ''}</span></div>
      <div className="send-bar" role="progressbar" aria-label="Envoi" aria-valuemin={0} aria-valuemax={queue.length} aria-valuenow={done}><i style={{ width: `${(done / queue.length) * 100}%` }} /></div>
      {over && halt && <div className="notice danger" role="alert"><Icon name="alert" /><div><strong>L’envoi s’est arrêté</strong>{halt}</div></div>}
      {over && left > 0 && <div className="notice info"><Icon name="info" />{left} client{left > 1 ? 's' : ''} pas encore contacté{left > 1 ? 's' : ''} : vous pourrez continuer depuis « À faire ».</div>}
      {over && manual.length > 0 && <div className="notice info"><Icon name="info" />{manual.length} client{manual.length > 1 ? 's' : ''} à contacter vous-même : un clic par client, le message est déjà écrit.</div>}
      {over && failed.length > 0 && !(halt && failed.length === 1) && (
        <div><div className="form-title">Pas envoyés ({failed.length})</div>
          <ul className="plain-list send-errors">{failed.map((f, i) => <li key={i}><strong>{f.firstName}</strong><span className="muted">{f.error}</span></li>)}</ul></div>
      )}
      {over && !halt && sent === queue.length && <div className="notice success"><Icon name="check" />Tous les clients choisis ont été contactés.</div>}
      {!over && <span className="field-hint">Laissez cette fenêtre ouverte. Chaque client reçoit le message sur le canal qu’il a choisi.</span>}
    </Modal>
  );
}

// ---------- Anniversaire en un clic ----------
/** « Souhaiter » : le message part tout de suite par le canal du client. */
export function useWish(reload: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const [manual, setManual] = useState<QueuedMessage | null>(null);
  const [doubt, setDoubt] = useState<BirthdayRow | null>(null);
  const send = async (b: BirthdayRow, again: boolean) => {
    setBusy(b.customerId);
    try {
      const r = await sendMessage(`/club/birthdays/${b.customerId}/send`, again);
      if (r.status === 'envoye') toast('success', `Message envoyé à ${b.firstName} par ${CHANNEL_LABELS[r.channel]}.`, 6000);
      else if (r.status === 'manual') setManual({ ...r.message, firstName: b.firstName });
      else toast('error', `${b.firstName} : ${r.error}`, 10_000);
    } catch (e) { toast('error', errorMessage(e)); }
    setBusy(null);
    reload();
  };
  return {
    busy,
    wish: (b: BirthdayRow) => { if (b.status === 'envoi') setDoubt(b); else void send(b, false); },
    dialogs: <>
      {manual && <SendDialog queue={[manual]} onClose={() => { setManual(null); reload(); }} />}
      {doubt && <DoubtDialog firstName={doubt.firstName} messageId={doubt.messageId!} onClose={() => { setDoubt(null); reload(); }} onResend={() => { setDoubt(null); void send(doubt, true); }} />}
    </>,
  };
}

/** Le service d'envoi n'a pas répondu : seul le responsable peut savoir si le client a reçu le message. */
export function DoubtDialog({ firstName, messageId, onResend, onClose }: { firstName: string; messageId: number; onResend: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const received = async () => {
    setBusy(true);
    try { await call('POST', `/club/messages/${messageId}/mark`, { status: 'envoye' }); onClose(); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal key="doubt" title={`${firstName} a-t-il reçu le message ?`} onClose={onClose} locked={busy}
      footer={<><button className="btn" disabled={busy} onClick={onResend}>Non, renvoyer</button><button className="btn btn-primary" disabled={busy} onClick={() => void received()}><Icon name="check" size={18} />Oui, reçu</button></>}>
      <p style={{ margin: 0 }}>La connexion a été coupée pendant l’envoi : le message est peut-être déjà parti. Vérifiez pour ne pas l’envoyer deux fois.</p>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

// ---------- Envoi à la main ----------
/** WhatsApp (gratuit) : ouvre chaque message prérempli ; l'utilisateur appuie sur Envoyer puis confirme, et le suivant s'ouvre tout seul. */
export function SendDialog({ queue: initial, onClose }: { queue: QueuedMessage[]; onClose: () => void }) {
  const toast = useToast();
  // Liste figée au départ : une mise à jour en arrière-plan ne fait jamais sauter un client.
  const [queue] = useState(initial);
  const [index, setIndex] = useState(0);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const m = queue[index];
  const next = (openNext = false) => {
    setOpened(false);
    setError('');
    const following = queue[index + 1];
    if (following) {
      setIndex(index + 1);
      if (openNext) void open(following, false);
      return;
    }
    toast('success', queue.length > 1 ? 'Tous les messages ont été traités.' : 'Message traité.');
    onClose();
  };
  if (!m) return null;
  const open = async (m: QueuedMessage, copy: boolean) => {
    setBusy(true);
    setError('');
    try {
      // Le serveur revérifie l'accord du client juste avant l'ouverture.
      const { message } = await call<{ message: OutgoingMessage }>('POST', `/club/messages/${m.id}/open`, {});
      if (copy) {
        await window.jarmonie.messages.copy(message.text);
        toast('success', `Message copié pour ${message.channel === 'email' ? message.address : formatPhone(message.address)}.`);
        setOpened(true);
      } else {
        const r = await window.jarmonie.messages.open(messageLink(message));
        if (r.ok) setOpened(true); else setError(r.error ?? 'Ouverture impossible.');
      }
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };
  const mark = async (status: 'envoye' | 'ignore') => {
    setBusy(true);
    try { await call('POST', `/club/messages/${m.id}/mark`, { status }); } catch (e) { setError(errorMessage(e)); setBusy(false); return; }
    setBusy(false);
    next(status === 'envoye');
  };
  return (
    <Modal key="by-hand" title={queue.length > 1 ? `Envoyer à ${m.firstName} (${index + 1} sur ${queue.length})` : `Envoyer à ${m.firstName}`} onClose={onClose} locked={busy}
      footer={<><button className="btn push-left" disabled={busy} onClick={() => void mark('ignore')}>Ne pas envoyer</button>
        {error && queue.length > 1 && <button className="btn" onClick={() => next()}>Passer</button>}
        <button className={`btn ${opened ? 'btn-primary' : ''}`} disabled={busy || !opened} onClick={() => void mark('envoye')}><Icon name="check" size={18} />C’est envoyé{index + 1 < queue.length && ', suivant'}</button></>}>
      <div className="bubble">{m.text}</div>
      <div className="row"><button className={`btn ${opened ? '' : 'btn-primary'}`} style={{ flex: 1 }} disabled={busy} onClick={() => void open(m, false)}><Icon name="message" size={18} />Ouvrir dans {m.channel === 'email' ? 'la messagerie' : CHANNEL_LABELS[m.channel]}</button>
        <button className="btn" disabled={busy} onClick={() => void open(m, true)}><Icon name="copy" size={18} />Copier</button></div>
      <span className="field-hint">{opened ? 'Vous l’avez envoyé ? Cliquez sur « C’est envoyé ».' : 'Le message s’ouvre déjà écrit. Il vous reste à appuyer sur Envoyer.'}</span>
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}

// ---------- Réglages : état des envois ----------
const FREE: Record<Channel, string> = {
  email: 'En un clic, avec votre Gmail, jusqu’à 100 par jour',
  sms: 'En un clic, numéros tunisiens (+216). Payant : crédits SMS Brevo',
  whatsapp: 'Le message s’ouvre déjà écrit : appuyez sur Envoyer',
};

/** Rien à activer ici : les comptes sont reliés sur le serveur. */
export function MessagingCard() {
  const [ready, setReady] = useState<MessagingStatus['ready'] | null>(null);
  const [test, setTest] = useState<Channel | null>(null);
  useEffect(() => { call<MessagingStatus>('GET', '/club/messaging').then((r) => setReady(r.ready), () => undefined); }, []);
  return (
    <section className="card card-pad stack messaging" aria-label="Envoi des messages">
      <div><h2>Envoi des messages</h2><span className="muted">Email et WhatsApp sont gratuits. Chaque client reçoit le message sur le canal qu’il a choisi.</span></div>
      {ready && [...CHANNELS].reverse().map((c) => (
        <div key={c} className="tier-row">
          <div className="row"><Icon name={c === 'email' ? 'send' : 'message'} size={20} /><div><div className="cell-title">{CHANNEL_LABELS[c]} <span className={`badge ${ready[c] || c === 'whatsapp' ? 'ok' : 'neutral'}`}>{ready[c] || c === 'whatsapp' ? 'Prêt' : c === 'sms' ? 'Désactivé' : 'Pas encore relié'}</span></div>
            <div className="cell-sub">{ready[c] || c === 'whatsapp' ? FREE[c] : 'En attendant, le message s’ouvre déjà écrit et vous l’envoyez'}</div></div></div>
          {ready[c] && <button className="btn btn-sm" aria-label={`Essayer ${CHANNEL_LABELS[c]}`} onClick={() => setTest(c)}>Essayer</button>}
        </div>
      ))}
      {test && <TestDialog channel={test} onClose={() => setTest(null)} />}
    </section>
  );
}

function TestDialog({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const [to, setTo] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'ok'>('idle');
  const [error, setError] = useState('');
  const email = channel === 'email';
  const send = async () => {
    setState('busy');
    setError('');
    try { await call('POST', '/club/messaging/test', { channel, to }); setState('ok'); } catch (e) { setError(errorMessage(e)); setState('idle'); }
  };
  return (
    <Modal title={`Essayer ${CHANNEL_LABELS[channel]}`} onClose={onClose} locked={state === 'busy'}
      footer={<><button className="btn" onClick={onClose}>Fermer</button><button className="btn btn-primary" disabled={state === 'busy' || !to.trim()} onClick={() => void send()}><Icon name="send" size={18} />{state === 'busy' ? 'Envoi…' : 'M’envoyer un essai'}</button></>}>
      <label className="field"><span>{email ? 'Votre email' : 'Votre numéro de téléphone'}</span>
        <input className="input" name="test-to" type={email ? 'email' : 'tel'} data-autofocus value={to} maxLength={120} onChange={(e) => { setTo(e.target.value); setError(''); setState('idle'); }} onKeyDown={(e) => { if (e.key === 'Enter' && to.trim() && state !== 'busy') void send(); }} /></label>
      {state === 'ok' && <div className="notice success" role="status"><Icon name="check" />Message parti. Regardez votre {email ? 'boîte email' : 'téléphone'}.</div>}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
