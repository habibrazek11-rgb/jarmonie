import { formatAmount, type CashReport, type Sale, type ShopSettings } from '@jarmonie/shared';

/**
 * Ticket thermique 80 mm. Le contenu tient dans 64 mm, centré : beaucoup d'imprimantes 80 mm n'impriment
 * réellement que 64 à 72 mm, et coupaient les bords gauche et droit d'un ticket de 72 mm.
 * Tout est en noir pur : une imprimante thermique ne sait pas faire de gris, le gris devient flou ou pointillé.
 */

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function dateFr(iso: string): string {
  return new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23',
    timeZone: 'Africa/Tunis', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(iso));
}

export interface TicketOptions {
  logoSrc?: string;
  reprint?: boolean;
}

export function ticketBody(sale: Sale, shop: ShopSettings, opts: TicketOptions = {}): string {
  const lines = sale.lines
    .map(
      (l) => `
      <div class="item">
        <div class="name">${esc(l.name)}${l.variant ? ` <span class="v">${esc(l.variant)}</span>` : ''}</div>
        <div class="row"><span>${l.quantity} × ${formatAmount(l.unitPrice)}</span><span>${formatAmount(l.lineTotal)}</span></div>
      </div>`,
    )
    .join('');
  const pay =
    sale.payment.method === 'especes'
      ? `<div class="row"><span>Espèces reçues</span><span>${formatAmount(sale.payment.cashReceived ?? 0)}</span></div>
         <div class="row strong"><span>Monnaie rendue</span><span>${formatAmount(sale.payment.change ?? 0)}</span></div>`
      : `<div class="row"><span>Carte bancaire</span><span>${formatAmount(sale.total)}</span></div>
         ${sale.payment.cardReference ? `<div class="row"><span>Réf. terminal</span><span>${esc(sale.payment.cardReference)}</span></div>` : ''}`;
  const items = sale.lines.reduce((n, l) => n + l.quantity, 0);
  return `
  <div class="ticket">
    ${opts.logoSrc ? `<img class="logo" src="${opts.logoSrc}" alt="">` : `<div class="shop">${esc(shop.shopName)}</div>`}
    <div class="center small">
      ${shop.addressLines.filter(Boolean).map(esc).join('<br>')}
      ${shop.phone ? `<br>Tél. ${esc(shop.phone)}` : ''}
      ${shop.taxId ? `<br>MF ${esc(shop.taxId)}` : ''}
    </div>
    ${opts.reprint ? '<div class="dup">DUPLICATA</div>' : ''}
    <div class="sep"></div>
    <div class="row small"><span>Ticket ${esc(sale.ticketNumber)}</span><span>${dateFr(sale.createdAt)}</span></div>
    <div class="row small"><span>Caissier : ${esc(sale.cashier.displayName)}</span></div>
    <div class="sep"></div>
    ${lines}
    <div class="sep"></div>
    <div class="row"><span>${items} article${items > 1 ? 's' : ''} — Sous-total</span><span>${formatAmount(sale.subtotal)}</span></div>
    ${sale.discount > 0 ? `<div class="row"><span>${esc(sale.discountLabel ?? 'Remise')}</span><span>−${formatAmount(sale.discount)}</span></div>` : ''}
    <div class="row total"><span>TOTAL TND</span><span>${formatAmount(sale.total)}</span></div>
    <div class="sep thin"></div>
    ${pay}
    ${sale.club ? `<div class="sep thin"></div><div class="row"><span>Club · ${esc(sale.club.firstName)}</span><span>+${sale.club.earned} points</span></div>
    <div class="row"><span>Solde</span><span>${sale.club.points} points</span></div>` : ''}
    ${sale.returns?.length ? `<div class="sep thin"></div>${sale.returns.map((r) => `
      <div class="row strong"><span>RETOUR ${esc(r.returnNumber)}</span><span>−${formatAmount(r.amount)}</span></div>
      <div class="row small"><span>${dateFr(r.createdAt)} · ${r.method === 'especes' ? 'espèces' : 'carte'}</span></div>
      ${r.lines.map((l) => `<div class="small">${l.quantity} × ${esc(l.name)}${l.variant ? ` ${esc(l.variant)}` : ''}</div>`).join('')}`).join('')}
      <div class="row strong"><span>Net après retour</span><span>${formatAmount(sale.total - sale.refunded)}</span></div>` : ''}
    <div class="sep"></div>
    <div class="footer">${esc(shop.ticketFooter)}</div>
  </div>`;
}

export const TICKET_CSS = `
  .ticket { width: 64mm; margin: 0 auto; padding: 2mm 0 6mm; font: 500 11.5px/1.35 'Inter Variable', 'Segoe UI', Arial, sans-serif;
            color: #000; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  /* Logo en noir plein, légèrement épaissi : « L'harmonie du goût préservée » reste net et gras à l'impression. */
  .ticket .logo { display: block; width: 50mm; margin: 0 auto 2mm;
                  filter: brightness(0) drop-shadow(0.25px 0 0 #000) drop-shadow(-0.25px 0 0 #000) drop-shadow(0 0.25px 0 #000); }
  .ticket .footer { text-align: center; font-size: 12px; font-weight: 800; margin-top: 1mm; }
  .ticket .shop { text-align: center; font-size: 18px; font-weight: 700; margin-bottom: 1mm; }
  .ticket .center { text-align: center; }
  .ticket .small { font-size: 10.5px; }
  .ticket .dup { text-align: center; font-weight: 700; letter-spacing: .2em; border: 1px solid #000; margin: 2mm 8mm 0; padding: .5mm; }
  .ticket .sep { border-top: 1px dashed #000; margin: 2mm 0; }
  .ticket .sep.thin { border-top-style: dotted; }
  .ticket .row { display: flex; justify-content: space-between; gap: 2mm; }
  .ticket .row span:last-child { text-align: right; white-space: nowrap; }
  .ticket .item { margin-bottom: 1.2mm; }
  .ticket .item .name { font-weight: 600; }
  .ticket .item .v { font-weight: 400; }
  .ticket .strong { font-weight: 700; }
  .ticket .total { font-size: 16px; font-weight: 800; margin-top: 1mm; }
`;

export function ticketDocument(sale: Sale, shop: ShopSettings, opts: TicketOptions = {}): string {
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
  <title>Ticket ${esc(sale.ticketNumber)}</title>
  <style>@page { size: 80mm auto; margin: 0 } html, body { margin: 0; background: #fff } ${TICKET_CSS}</style>
  </head><body>${ticketBody(sale, shop, opts)}</body></html>`;
}

/** Rapport de caisse (rapport X pendant la session, rapport Z après la clôture), 80 mm. */
export function cashReportBody(report: CashReport, shop: ShopSettings, opts: { logoSrc?: string } = {}): string {
  const s = report.session;
  const closed = s.status === 'cloturee';
  const row = (label: string, value: string, cls = '') => `<div class="row ${cls}"><span>${esc(label)}</span><span>${value}</span></div>`;
  const signed = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + formatAmount(Math.abs(v));
  return `
  <div class="ticket">
    ${opts.logoSrc ? `<img class="logo" src="${opts.logoSrc}" alt="">` : `<div class="shop">${esc(shop.shopName)}</div>`}
    <div class="dup">${closed ? 'RAPPORT Z — CLÔTURE' : 'RAPPORT X — EN COURS'}</div>
    <div class="sep"></div>
    ${row(`Session n° ${s.id}`, '')}
    ${row('Ouverture', dateFr(s.openedAt), 'small')}
    ${row('Par', esc(s.openedBy), 'small')}
    ${closed ? row('Clôture', dateFr(s.closedAt!), 'small') + row('Par', esc(s.closedBy ?? ''), 'small') : row('Édité le', dateFr(new Date().toISOString()), 'small')}
    <div class="sep"></div>
    ${row(`Ventes (${s.salesCount})`, formatAmount(s.salesTotal), 'strong')}
    ${row('dont espèces', formatAmount(s.cashSales))}
    ${row('dont carte', formatAmount(s.cardSales))}
    ${s.discounts > 0 ? row('Remises accordées', formatAmount(s.discounts)) : ''}
    ${s.refundsCount > 0 ? row(`Retours (${s.refundsCount})`, `−${formatAmount(s.cashRefunds + s.cardRefunds)}`) + row('Ventes nettes', formatAmount(s.salesTotal - s.cashRefunds - s.cardRefunds), 'strong') : ''}
    <div class="sep thin"></div>
    ${row('Fond de caisse', formatAmount(s.openingFloat))}
    ${row('+ Ventes espèces', formatAmount(s.cashSales))}
    ${row('+ Entrées', formatAmount(s.cashIn))}
    ${row('− Sorties', formatAmount(s.cashOut))}
    ${s.cashRefunds > 0 ? row('− Retours en espèces', formatAmount(s.cashRefunds)) : ''}
    ${row('Espèces attendues', formatAmount(s.expectedCash), 'strong')}
    ${closed ? row('Espèces comptées', formatAmount(s.countedCash ?? 0), 'strong') + row('Écart', signed(s.difference ?? 0), 'total') : ''}
    ${report.movements.length ? `<div class="sep thin"></div><div class="small strong">Mouvements d’espèces</div>
      ${report.movements.map((m) => row(`${m.kind === 'entree' ? '+' : '−'} ${m.reason}`, formatAmount(m.amount), 'small')).join('')}` : ''}
    ${report.byCashier.length ? `<div class="sep thin"></div><div class="small strong">Par caissier</div>
      ${report.byCashier.map((c) => row(`${c.name} (${c.count})`, formatAmount(c.total), 'small')).join('')}` : ''}
    ${report.topProducts.length ? `<div class="sep thin"></div><div class="small strong">Meilleures ventes</div>
      ${report.topProducts.slice(0, 5).map((p) => row(`${p.quantity} × ${p.name}${p.variant ? ' ' + p.variant : ''}`, formatAmount(p.total), 'small')).join('')}` : ''}
    ${s.note ? `<div class="sep thin"></div><div class="small">Note : ${esc(s.note)}</div>` : ''}
    <div class="sep"></div>
    <div class="center small">Montants en TND</div>
  </div>`;
}

export function cashReportDocument(report: CashReport, shop: ShopSettings, opts: { logoSrc?: string } = {}): string {
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
  <title>Rapport de caisse ${report.session.id}</title>
  <style>@page { size: 80mm auto; margin: 0 } html, body { margin: 0; background: #fff } ${TICKET_CSS}</style>
  </head><body>${cashReportBody(report, shop, opts)}</body></html>`;
}