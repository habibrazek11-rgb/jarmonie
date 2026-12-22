import { useState } from 'react';
import { Icon } from '../components/Icon';
import { errorMessage } from './api';

/** Dates et heures du personnel, toujours à l'heure de Tunis (UTC+1 toute l'année), quel que soit le réglage du PC. */
export const TZ = 'Africa/Tunis';
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hourCycle: 'h23', ...o });
const timeFmt = fmt({ hour: '2-digit', minute: '2-digit' });
const dayFmt = fmt({ weekday: 'short', day: '2-digit', month: 'short' });
const stampFmt = fmt({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const time = (iso: string) => timeFmt.format(new Date(iso));
export const day = (iso: string) => dayFmt.format(new Date(iso));
/** « 17/12/2026 14:24 » */
export const stamp = (iso: string) => stampFmt.format(new Date(iso)).replace(',', '');
/** Jour AAAA-MM-JJ → affichage, sans décalage de fuseau. */
export const dateOnly = (d: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(`${d}T00:00:00Z`));
/** Jour AAAA-MM-JJ → « mardi 24 novembre » */
export const longDay = (d: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${d}T00:00:00Z`));
/** Champ « datetime-local » à l'heure de Tunis. */
export const toField = (iso: string) => new Date(Date.parse(iso) + 3600_000).toISOString().slice(0, 16);
export const fromField = (v: string) => new Date(`${v}:00+01:00`).toISOString();
export const todayStr = () => toField(new Date().toISOString()).slice(0, 10);
export const monthLabel = (m: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m}-01T00:00:00Z`));
export const shiftMonth = (m: string, n: number) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
export const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** Enregistrement d'une fenêtre : état occupé et message d'erreur. */
export function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return { busy, error, setError, run, alert: error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div> };
}
