import { useEffect, useRef } from 'react';

/**
 * Rangée des chiffres d'un clavier AZERTY sans Maj. Un lecteur réglé en QWERTY branché sur un Windows
 * en AZERTY (cas fréquent en Tunisie et en France) « tape » ces caractères au lieu des chiffres :
 * 84001021 arrive sous la forme _'àà&àé&.
 */
const AZERTY_DIGITS: Record<string, string> = { '&': '1', 'é': '2', '"': '3', "'": '4', '(': '5', '-': '6', 'è': '7', '_': '8', 'ç': '9', 'à': '0' };

export interface NormalizedCode { code: string; layoutFixed: boolean }

/** Nettoie un code lu (espaces, caractères de contrôle) et corrige une disposition clavier inversée. */
export function normalizeScan(raw: string): NormalizedCode {
  const t = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const chars = [...t];
  if (chars.length >= 4 && chars.every((c) => c in AZERTY_DIGITS) && chars.some((c) => c !== '-')) {
    return { code: chars.map((c) => AZERTY_DIGITS[c]).join(''), layoutFixed: true };
  }
  return { code: t, layoutFixed: false };
}

/** Une rafale plus rapide que la frappe humaine : < 35 ms en moyenne entre deux caractères. */
const BURST_AVG_MS = 35;
/** Écart au-delà duquel une nouvelle saisie commence. */
const RESET_GAP_MS = 80;
/** Sans suffixe (ni Entrée ni Tab), le scan est considéré terminé après ce silence. */
const IDLE_END_MS = 140;
const MIN_LEN = 4;

/**
 * Lecteur de codes-barres en émulation clavier (« keyboard wedge »), comme le SYBLE en mode USB-HID clavier.
 * Reconnaît une rafale de caractères terminée par Entrée, Tab, ou par un court silence si le lecteur n'envoie
 * aucun suffixe. La frappe manuelle (lente) n'est jamais interceptée. Hors des champs marqués data-scan-target,
 * les champs de saisie (quantités, remises, paiement) gardent leur comportement normal.
 */
export function useScanner(onScan: (code: string) => void, enabled: boolean) {
  const buf = useRef('');
  const last = useRef(0);
  const intervals = useRef<number[]>([]);
  const idle = useRef<number | null>(null);
  const cb = useRef(onScan);
  cb.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    const isBurst = () => {
      const n = intervals.current.length;
      return buf.current.length >= MIN_LEN && n > 0 && intervals.current.reduce((a, b) => a + b, 0) / n < BURST_AVG_MS;
    };
    const reset = () => { buf.current = ''; intervals.current = []; if (idle.current) { clearTimeout(idle.current); idle.current = null; } };
    const fire = () => { const code = buf.current; reset(); cb.current(code); };

    const handler = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (typing && !t.hasAttribute('data-scan-target')) { reset(); return; }
      const now = performance.now();
      const gap = now - last.current;
      last.current = now;
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (isBurst()) {
          e.preventDefault();
          e.stopPropagation();
          fire();
        } else reset();
        return;
      }
      if (e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return;
      if (gap > RESET_GAP_MS) { buf.current = ''; intervals.current = []; } else intervals.current.push(gap);
      buf.current += e.key;
      if (idle.current) clearTimeout(idle.current);
      idle.current = window.setTimeout(() => { idle.current = null; if (isBurst() && buf.current.length >= 6) fire(); else reset(); }, IDLE_END_MS);
    };
    window.addEventListener('keydown', handler, true);
    return () => { window.removeEventListener('keydown', handler, true); reset(); };
  }, [enabled]);
}
