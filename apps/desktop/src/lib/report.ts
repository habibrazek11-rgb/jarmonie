import { formatAmount, type ShopSettings } from '@jarmonie/shared';

/** Données d'un écran à télécharger, en PDF (à lire, imprimer, envoyer) ou en CSV (Excel). */

/** text : libre · amount : millimes · number : quantité déjà formatée ou entier · code : chiffres à garder tels quels (code-barres, téléphone). */
export type ColumnKind = 'text' | 'amount' | 'number' | 'code';
export interface ReportColumn {
  label: string;
  kind?: ColumnKind;
  /** Ligne de total en bas du tableau (PDF). */
  total?: boolean;
}
export type ReportCell = string | number | null;
export interface ReportSection {
  title: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
  /** Précision affichée sous le titre (période, limite…). */
  note?: string;
}
export interface ReportDoc {
  title: string;
  /** Début du nom du fichier, sans accent ni espace. */
  file: string;
  subtitle?: string;
  facts?: [string, string][];
  landscape?: boolean;
  sections: ReportSection[];
}
export type ReportFormat = 'pdf' | 'csv';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const isEmpty = (v: ReportCell) => v === null || v === '';

// ---------- CSV ----------

/** Excel en français : point-virgule, virgule décimale, UTF-8 avec marque d'ordre (accents). */
function csvCell(v: ReportCell, kind: ColumnKind = 'text'): string {
  if (isEmpty(v)) return '';
  if (kind === 'amount') return formatAmount(Number(v)).replace(/[\s  ]/g, '').replace('−', '-');
  if (kind === 'number') return String(v).replace(/[\s  ]/g, '').replace('−', '-').replace('.', ',');
  let s = String(v);
  // Excel retirerait les zéros initiaux et arrondirait les codes longs : ="0012…" les garde.
  if (kind === 'code' && /^\+?\d[\d ]*$/.test(s)) return `"=""${s}"""`;
  // Un texte qui commence par = + - @ serait exécuté comme une formule.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportCsv(doc: ReportDoc): string {
  const table = (x: ReportSection) => [x.columns.map((c) => csvCell(c.label)).join(';'), ...x.rows.map((r) => r.map((v, i) => csvCell(v, x.columns[i]!.kind)).join(';'))];
  // Un seul tableau : en-têtes dès la première ligne, directement triable et filtrable.
  if (doc.sections.length === 1) return '﻿' + table(doc.sections[0]!).join('\r\n') + '\r\n';
  const head = [csvCell(doc.title), ...(doc.subtitle ? [csvCell(doc.subtitle)] : []), ...(doc.facts ?? []).map(([k, v]) => `${csvCell(k)};${csvCell(v)}`)];
  return '﻿' + [head, ...doc.sections.map((x) => [csvCell(x.title), ...(x.note ? [csvCell(x.note)] : []), ...table(x)])].map((b) => b.join('\r\n')).join('\r\n\r\n') + '\r\n';
}

// ---------- PDF ----------

const shown = (v: ReportCell, kind: ColumnKind = 'text') => (isEmpty(v) ? '—' : kind === 'amount' ? formatAmount(Number(v)) : String(v));
const right = (k?: ColumnKind) => (k === 'amount' || k === 'number' ? ' class="r"' : '');

function tableHtml(x: ReportSection): string {
  const totals = x.rows.length > 1 && x.columns.some((c) => c.total);
  const sum = (i: number) => x.rows.reduce((n, r) => n + Number(r[i] ?? 0), 0);
  const row = (r: ReportCell[], n: number) => `<tr${n % 2 ? ' class="alt"' : ''}>${r.map((v, i) => `<td${right(x.columns[i]!.kind)}>${esc(shown(v, x.columns[i]!.kind))}</td>`).join('')}</tr>`;
  const lines = x.rows.map(row);
  // La dernière ligne reste avec le total : jamais un total seul en haut d'une page.
  const last = totals ? lines.pop()! : '';
  return `<section${x.rows.length <= 8 ? ' class="keep"' : ''}><h2>${esc(x.title)} <small>${x.rows.length} ligne${x.rows.length > 1 ? 's' : ''}</small></h2>${x.note ? `<p class="note">${esc(x.note)}</p>` : ''}
${!x.rows.length ? '<p class="none">Aucune donnée.</p>' : `<table>
<thead><tr>${x.columns.map((c) => `<th${right(c.kind)}>${esc(c.label)}</th>`).join('')}</tr></thead>
<tbody>${lines.join('')}</tbody>
${totals ? `<tbody class="keep">${last}<tr class="total">${x.columns.map((c, i) => `<td${right(c.kind)}>${c.total ? esc(shown(sum(i), c.kind)) : i === 0 ? 'Total' : ''}</td>`).join('')}</tr></tbody>` : ''}
</table>`}</section>`;
}

export function reportHtml(doc: ReportDoc, shop: ShopSettings, opts: { logoSrc: string; madeAt: string; madeBy: string }): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(doc.title)}</title><style>
* { box-sizing: border-box; }
body { margin: 0; font: 9.5pt/1.4 "Segoe UI", Arial, sans-serif; color: #272a21; font-variant-numeric: tabular-nums; -webkit-print-color-adjust: exact; }
header { display: flex; align-items: center; gap: 18px; padding-bottom: 10px; border-bottom: 2px solid #ae8c47; }
header img { height: 46px; }
header .shop { margin-left: auto; text-align: right; font-size: 8.5pt; color: #555848; }
h1 { margin: 16px 0 2px; font: 700 19pt Cambria, Georgia, serif; color: #3c461a; }
.sub { margin: 0; color: #555848; }
.facts { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 0; }
.facts div { flex: 1 1 110px; max-width: 260px; padding: 7px 10px; border: 1px solid #e7e2d5; border-radius: 6px; background: #faf8f2; }
.facts dt { font-size: 7.5pt; text-transform: uppercase; letter-spacing: .04em; color: #7a5f22; }
.facts dd { margin: 0; font-size: 11.5pt; font-weight: 700; }
section { margin-top: 20px; }
h2 { margin: 0 0 6px; font: 700 12.5pt Cambria, Georgia, serif; color: #3c461a; break-after: avoid; }
h2 small { font: 8.5pt "Segoe UI", Arial, sans-serif; color: #555848; }
.note, .none { margin: 0 0 6px; color: #555848; font-size: 8.5pt; break-after: avoid; }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
th { padding: 6px 7px; background: #4f5b21; color: #fff; font-size: 8pt; text-align: left; vertical-align: bottom; }
td { padding: 5px 7px; border-bottom: 1px solid #e7e2d5; vertical-align: top; overflow-wrap: anywhere; }
tr, .keep { break-inside: avoid; }
.alt td { background: #faf8f2; }
.r { text-align: right; white-space: nowrap; }
.total td { font-weight: 700; background: #eef0df !important; border-top: 1.5px solid #4f5b21; }
</style></head><body>
<header><img src="${opts.logoSrc}" alt=""><div class="shop"><strong>${esc(shop.shopName)}</strong>${[...shop.addressLines, shop.phone, shop.taxId ? `MF : ${shop.taxId}` : ''].filter(Boolean).map((l) => `<br>${esc(l)}`).join('')}</div></header>
<h1>${esc(doc.title)}</h1>
<p class="sub">${doc.subtitle ? esc(doc.subtitle) + '<br>' : ''}Document créé le ${esc(opts.madeAt)} par ${esc(opts.madeBy)} · montants en TND</p>
${doc.facts?.length ? `<dl class="facts">${doc.facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
${doc.sections.map(tableHtml).join('\n')}
</body></html>`;
}
