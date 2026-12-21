import type { Channel, OutgoingMessage } from '@jarmonie/shared';

/**
 * Envoi en un clic : emails par le compte Gmail de la boutique (gratuit, petit script Google, docs/gmail-envoi.gs, 100 par jour),
 * SMS par Brevo (payant, crédits SMS prépayés). WhatsApp n'a pas d'envoi automatique gratuit et autorisé : le message s'ouvre prérempli.
 * Les comptes sont des variables du serveur, jamais dans l'application. Un canal non configuré n'envoie rien.
 */

// Plus courts que l'attente de l'application (15 s). Le script Google met parfois plusieurs secondes à démarrer.
const SMS_TIMEOUT_MS = 8_000;
const EMAIL_TIMEOUT_MS = 11_000;
const GMAIL_SCRIPT = /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/;
const BREVO_SMS = 'https://api.brevo.com/v3/transactionalSMS/send';
/** Nom enregistré dans Brevo : 3 à 11 lettres ou chiffres, dont une lettre, sans espace ni accent. */
const SMS_SENDER = /^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/;

export interface MessagingConfig { gmailScript: string; brevoKey: string; smsSender: string }

/** transactional : confirmation ou alerte attendue par le client. marketing : offres et vœux du Club. */
export type SmsKind = 'transactional' | 'marketing';

export function messagingFromEnv(env: NodeJS.ProcessEnv = process.env): MessagingConfig {
  const read = (k: string) => (env[k] ?? '').trim();
  return { gmailScript: read('GMAIL_SCRIPT_URL'), brevoKey: read('BREVO_API_KEY'), smsSender: read('BREVO_SMS_SENDER') };
}

export const readyChannels = (c: MessagingConfig): Record<Channel, boolean> => ({
  whatsapp: false,
  sms: !!c.brevoKey && SMS_SENDER.test(c.smsSender),
  email: GMAIL_SCRIPT.test(c.gmailScript),
});

// ---------- Envoi ----------
/** stop : problème de compte, les messages suivants échoueraient aussi. unknown : réponse non reçue, le message est peut-être parti. */
export type SendResult = { ok: true } | { ok: false; error: string; stop?: boolean; unknown?: boolean };
interface Reply { status: number; body: any }

/** Erreurs où la demande n'a jamais atteint le service : renvoyer est sans risque. */
const NOT_SENT = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];
const UNKNOWN: SendResult = { ok: false, unknown: true, error: 'Le service d’envoi n’a pas répondu : le message est peut-être parti. Vérifiez avant de renvoyer.' };
const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').slice(0, 160);

async function request(url: string, headers: Record<string, string>, body: object, timeout: number, redirect: 'error' | 'follow'): Promise<Reply | SendResult> {
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout), redirect,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code ?? '';
    if (NOT_SENT.includes(code)) return { ok: false, error: 'Service d’envoi injoignable : vérifiez la connexion Internet, puis réessayez.', stop: true };
    return UNKNOWN;
  }
}

/** Le script répond toujours en JSON ; une page web à la place veut dire que Google ne l'a pas exécuté. */
function emailResult({ status, body }: Reply): SendResult {
  if (body?.ok === true) return { ok: true };
  if (body?.code === 'limit') return { ok: false, stop: true, error: 'Limite gratuite atteinte (100 emails par jour) : continuez demain.' };
  if (body?.code === 'address') return { ok: false, error: 'Adresse email refusée : vérifiez-la dans la fiche du client.' };
  if (body?.code) return { ok: false, stop: true, error: `Gmail a refusé l’envoi : ${clean(body.message)}` };
  if (status === 429) return { ok: false, stop: true, error: 'Trop d’emails à la fois : attendez une minute, puis réessayez.' };
  if (status >= 500) return UNKNOWN;
  if (status === 404) return { ok: false, stop: true, error: 'Script Gmail introuvable : vérifiez l’adresse collée sur le serveur.' };
  return { ok: false, stop: true, error: 'Google bloque le script : redéployez-le avec « Qui a accès : Tout le monde » et acceptez l’autorisation.' };
}

function smsError({ status, body }: Reply): SendResult {
  const text = clean(body?.message);
  const code = String(body?.code ?? '');
  const all = `${code} ${text}`;
  const stop = (error: string): SendResult => ({ ok: false, stop: true, error });
  if (status === 401 && /\bIP\b/i.test(text)) return stop('Brevo bloque l’adresse du serveur : dans Brevo, ouvrez Sécurité puis Adresses IP autorisées, et désactivez ce blocage.');
  if (status === 401) return stop('Brevo refuse la clé : elle est à remplacer sur le serveur.');
  if (status === 402 || /credit/i.test(all)) return stop('Crédit SMS épuisé : rechargez-le dans Brevo, puis réessayez.');
  if (status === 403 || /account_under_validation|permission_denied/i.test(code)) return stop(`Brevo n’a pas encore activé les SMS sur ce compte. ${text}`.trim());
  if (status === 429) return stop('Trop de SMS à la fois : attendez une minute, puis réessayez.');
  if (status >= 500) return UNKNOWN;
  if (/sender/i.test(text)) return stop('Nom d’expéditeur refusé : il doit être enregistré et accepté dans Brevo pour la Tunisie.');
  if (/phone|recipient|mobile/i.test(text)) return { ok: false, error: 'Numéro refusé : vérifiez-le dans la fiche du client.' };
  return { ok: false, error: `SMS refusé par Brevo : ${text || `erreur ${status}`}` };
}

const GSM = new Set('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€');
/** Apostrophes et accents rares remplacés : un SMS en alphabet simple contient 160 caractères au lieu de 70, donc coûte moins de crédits. */
export function smsText(text: string): string {
  const simple = text.replace(/[\u00a0\u202f]/g, ' ').replace(/[’‘]/g, "'").replace(/« ?| ?»|[“”]/g, '"').replace(/…/g, '...').replace(/[–—]/g, '-').replace(/œ/g, 'oe').replace(/Œ/g, 'OE');
  return [...simple].map((c) => {
    if (GSM.has(c)) return c;
    const plain = c.normalize('NFD').replace(/\p{M}/gu, '');
    return GSM.has(plain) ? plain : c;
  }).join('');
}

const needsUnicode = (text: string) => [...text].some((ch) => !GSM.has(ch));

async function sendSms(c: MessagingConfig, to: string, text: string, kind: SmsKind): Promise<SendResult> {
  if (!/^\+216[2-9]\d{7}$/.test(to)) return { ok: false, error: 'SMS réservé aux numéros tunisiens (+216 et 8 chiffres).' };
  const content = smsText(text);
  const r = await request(BREVO_SMS, { 'api-key': c.brevoKey }, { sender: c.smsSender, recipient: to.slice(1), content, type: kind, unicodeEnabled: needsUnicode(content) }, SMS_TIMEOUT_MS, 'error');
  return 'ok' in r ? r : r.status < 300 ? { ok: true } : smsError(r);
}

/** Envoie un message par son canal. kind ne concerne que les SMS. Ne lève jamais d'erreur : le résultat dit si le message est parti, refusé ou incertain. */
export async function deliver(c: MessagingConfig, shopName: string, m: Pick<OutgoingMessage, 'channel' | 'address' | 'subject' | 'text'>, kind: SmsKind): Promise<SendResult> {
  if (m.channel === 'whatsapp') return { ok: false, error: 'WhatsApp s’envoie depuis l’application WhatsApp.' };
  // Dernier garde-fou : un canal non configuré n'envoie rien.
  if (!readyChannels(c)[m.channel]) return { ok: false, stop: true, error: 'Ce canal n’est pas configuré sur le serveur.' };
  if (m.channel === 'sms') return sendSms(c, m.address, m.text, kind);
  const r = await request(c.gmailScript, {}, { to: m.address, name: shopName, subject: m.subject || shopName, text: m.text }, EMAIL_TIMEOUT_MS, 'follow'); // Google répond par une redirection
  return 'ok' in r ? r : emailResult(r);
}
