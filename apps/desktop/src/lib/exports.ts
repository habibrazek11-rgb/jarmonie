import {
  can, categoryLevel, CHANNEL_LABELS, formatAmount, formatMinutes, formatPercent, productMargin, GRANTS, itemsIn, LEAVE_KINDS, LEAVE_LABELS, qtyInput, pointsOf, ROLE_LABELS, stockLevel,
  type AuthSession, type CashReport, type CashSession, type Category, type ClubCustomer, type Employee, type Leave, type MonthRow, type Product, type RevenueReport,
  type StockMovement, type TimeEntry, type UserSummary,
  CORRECTION_LABELS, DAY_STATUS_LABELS, formatCoef, PAY_KIND_LABELS, PLANNED_LABELS, PRESENCE_LABELS,
  type HrCorrection, type PayOperation, type PayrollSettings, type PaySummary, type PlanWeek,
} from '@jarmonie/shared';
import { call } from './api';
import { moveLabel } from './moves';
import type { ReportCell, ReportColumn, ReportDoc, ReportSection } from './report';

/** Contenu du bouton « Télécharger » de chaque écran : toutes les lignes du filtre en cours, pas seulement la page affichée. */

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', hourCycle: 'h23', ...o });
const dateTimeFmt = fmt({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** « 17/12/2026 14:24 » : reconnu comme une date par Excel en français. */
const at = (iso: string | null) => (iso ? dateTimeFmt.format(new Date(iso)).replace(/,? (à )?/, ' ') : null);
/** Jour AAAA-MM-JJ, sans décalage de fuseau. */
const day = (d: string | null) => (d ? d.split('-').reverse().join('/') : null);
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;
const period = (from: string, to: string) => (from && from === to ? `Le ${day(from)}` : from && to ? `Du ${day(from)} au ${day(to)}` : from ? `Depuis le ${day(from)}` : to ? `Jusqu’au ${day(to)}` : 'Toutes les dates');
const filters = (label: string | null, q: string) => [label && `Filtre : ${label}`, q.trim() && `Recherche : « ${q.trim()} »`].filter(Boolean).join(' · ') || undefined;
const LEVEL = { ok: 'En stock', bas: 'Stock bas', rupture: 'Rupture' } as const;
const unit = (u: string | null) => u ?? 'pièce';
const amount = (label: string, total = true): ReportColumn => ({ label, kind: 'amount', total });
const number = (label: string, total = false): ReportColumn => ({ label, kind: 'number', total });
const text = (label: string): ReportColumn => ({ label });
const code = (label: string): ReportColumn => ({ label, kind: 'code' });

export function productsReport(list: Product[], filterLabel: string | null, q: string): ReportDoc {
  return {
    title: 'Produits', file: 'produits', subtitle: filters(filterLabel, q), landscape: true, facts: [['Produits', String(list.length)]],
    sections: [{
      title: 'Liste des produits',
      columns: [text('Référence'), code('Code-barres'), text('Produit'), text('Variante'), text('Famille'), text('Matières premières'), amount('Prix d’achat net TND', false), amount('Prix TND', false), text('Marge'),
        number('Stock'), text('Unité'), number('Seuil d’alerte'), text('Statut')],
      rows: list.map((p) => [p.sku, p.barcode, p.name, p.variant, p.family, p.categories.map((c) => c.name).join(', '), productMargin(p)?.net ?? null, p.price > 0 ? p.price : null,
        ((m) => (m === null || m === undefined ? null : `${formatPercent(m)} %`))(productMargin(p)?.margin),
        p.trackStock ? qtyInput(p.stock, p.unit) : null, p.trackStock ? unit(p.unit) : 'non suivi', p.trackStock ? qtyInput(p.lowStockThreshold, p.unit) : null, p.active ? 'Actif' : 'Inactif']),
    }],
  };
}

const categoryState = (c: Category) => (c.stock === null ? 'Non suivi' : LEVEL[categoryLevel(c)]);

export function categoriesReport(list: Category[], rank: (c: Category) => number, value: (id: number) => number, filterLabel: string | null, q: string): ReportDoc {
  return {
    title: 'Matières premières', file: 'categories', subtitle: filters(filterLabel, q), landscape: true, facts: [['Matières premières', String(list.length)]],
    sections: [{
      title: 'Liste des matières premières',
      columns: [number('N°'), text('Matière première'), number('Produits'), number('Stock'), text('Unité'), number('Seuil d’alerte'), text('État du stock'), text('À la vente'), amount('Valeur des produits TND', false)],
      rows: list.map((c) => [rank(c), c.name, c.productCount, c.stock === null ? null : qtyInput(c.stock, c.unit), unit(c.unit), c.stock === null ? null : qtyInput(c.lowStockThreshold, c.unit),
        categoryState(c), c.active ? 'Visible' : 'Masquée', value(c.id)]),
      note: 'Valeur des produits : prix de vente × articles en stock. Un produit présent dans plusieurs matières premières compte dans chacune.',
    }],
  };
}

/** Nombre maximal de mouvements que le serveur renvoie en une fois. */
const MOVES_MAX = 500;

export async function stockReport(o: { products: Product[] | null; categories: Category[] | null; only: string | null; movesOf: string; filterLabel: string | null; q: string }): Promise<ReportDoc> {
  const { movements } = await call<{ movements: StockMovement[] }>('GET', `/stock/movements?limit=${MOVES_MAX}${o.movesOf}`);
  const stock: ReportSection = o.products
    ? {
      title: 'Stock des produits',
      columns: [text('Référence'), text('Produit'), text('Variante'), number('Stock'), text('Unité'), number('Articles'), number('Seuil d’alerte'), text('État')],
      rows: o.products.map((p) => (p.trackStock
        ? [p.sku, p.name, p.variant, qtyInput(p.stock, p.unit), unit(p.unit), itemsIn(p), qtyInput(p.lowStockThreshold, p.unit), LEVEL[stockLevel(p)]]
        : [p.sku, p.name, p.variant, null, null, null, null, 'Non suivi'])),
    }
    : {
      title: 'Stock des matières premières',
      columns: [text('Matière première'), number('Produits'), number('Stock'), text('Unité'), number('Seuil d’alerte'), text('État')],
      rows: o.categories!.map((c) => [c.name, c.productCount, c.stock === null ? null : qtyInput(c.stock, c.unit), unit(c.unit), c.stock === null ? null : qtyInput(c.lowStockThreshold, c.unit), categoryState(c)]),
    };
  return {
    title: 'Stocks', file: o.products ? 'stocks-produits' : 'stocks-matieres-premieres', landscape: true, subtitle: filters(o.filterLabel, o.q),
    sections: [stock, {
      title: o.only ? `Mouvements de « ${o.only} »` : 'Mouvements de stock',
      note: movements.length === MOVES_MAX ? `Les ${MOVES_MAX} mouvements les plus récents.` : undefined,
      columns: [text('Date'), text('Produit ou matière première'), text('Mouvement'), number('Quantité'), text('Unité'), amount('Prix d’achat net TND', false), text('Ticket'), text('Utilisateur'), text('Note')],
      rows: movements.map((m) => [at(m.createdAt), m.productName, moveLabel(m), qtyInput(m.delta, m.unit), unit(m.unit), m.unitCost, m.saleTicket, m.userName, m.note]),
    }],
  };
}

interface SaleRow { id: number; ticketNumber: string; createdAt: string; total: number; refunded: number; paymentMethod: 'especes' | 'carte'; cashierName: string; items: number }

export async function salesReport(from: string, to: string, q: string): Promise<ReportDoc> {
  const PAGE = 200;
  const sales: SaleRow[] = [];
  let summary = { count: 0, total: 0, cash: 0, card: 0, refunded: 0 };
  for (;;) {
    const params = new URLSearchParams({ limit: String(PAGE) });
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (q.trim()) params.set('q', q.trim());
    if (sales.length) params.set('beforeId', String(sales.at(-1)!.id));
    const r = await call<{ sales: SaleRow[]; summary: typeof summary }>('GET', `/sales?${params}`);
    if (!sales.length) summary = r.summary;
    sales.push(...r.sales);
    if (r.sales.length < PAGE) break;
  }
  return {
    title: 'Historique des ventes', file: 'ventes', subtitle: [period(from, to), filters(null, q)].filter(Boolean).join(' · '),
    facts: [['Chiffre d’affaires', formatAmount(summary.total)], ['Ventes', String(summary.count)], ['Espèces', formatAmount(summary.cash)], ['Carte', formatAmount(summary.card)], ['Retours', formatAmount(summary.refunded)]],
    sections: [{
      title: 'Ventes',
      columns: [text('Ticket'), text('Date'), text('Caissier'), text('Paiement'), number('Articles', true), amount('Total TND'), amount('Retours TND')],
      rows: sales.map((x) => [x.ticketNumber, at(x.createdAt), x.cashierName, x.paymentMethod === 'especes' ? 'Espèces' : 'Carte', x.items, x.total, x.refunded || null]),
    }],
  };
}

export function revenueDoc(r: RevenueReport): ReportDoc {
  const product = (p: { name: string; variant: string | null }) => [p.name, p.variant].filter(Boolean).join(' · ');
  return {
    title: 'Revenus', file: 'revenus', subtitle: period(r.from, r.to),
    facts: [
      ['Chiffre d’affaires', formatAmount(r.summary.total)], ['Ventes', String(r.summary.count)], ['Panier moyen', formatAmount(r.summary.averageBasket)], ['Articles vendus', String(r.summary.items)],
      ['Espèces', formatAmount(r.summary.cash)], ['Carte', formatAmount(r.summary.card)], ['Remises', formatAmount(r.summary.discounts)], ['Période précédente', formatAmount(r.previous.total)],
      ['Entrées d’espèces', formatAmount(r.cashMovements.in)], ['Sorties d’espèces', formatAmount(r.cashMovements.out)],
      ['Retours remboursés', formatAmount(r.summary.refunds)], ['Chiffre d’affaires net', formatAmount(r.summary.total - r.summary.refunds)],
    ],
    sections: [
      { title: 'Par jour', columns: [text('Jour'), number('Ventes', true), amount('Espèces'), amount('Carte'), amount('Total TND')], rows: r.daily.map((d) => [day(d.day), d.count, d.cash, d.card, d.total]) },
      { title: 'Par matière première', columns: [text('Matière première'), number('Articles', true), amount('Total TND')], rows: r.byCategory.map((c) => [c.name, c.quantity, c.total]) },
      { title: 'Meilleures ventes', note: 'Les 10 premiers produits.', columns: [text('Produit'), number('Articles'), amount('Total TND', false)], rows: r.topProducts.map((p) => [product(p), p.quantity, p.total]) },
      { title: 'Par caissier', columns: [text('Caissier'), number('Ventes', true), amount('Total TND')], rows: r.byCashier.map((c) => [c.name, c.count, c.total]) },
      { title: 'Par heure', columns: [text('Heure'), number('Ventes', true), amount('Total TND')], rows: r.hourly.filter((h) => h.count > 0).map((h) => [`${String(h.hour).padStart(2, '0')} h`, h.count, h.total]) },
    ],
  };
}

const SESSIONS_MAX = 200;

export async function cashDoc(): Promise<ReportDoc> {
  const [{ report }, { sessions }] = await Promise.all([
    call<{ report: CashReport | null }>('GET', '/cash/current'),
    call<{ sessions: CashSession[] }>('GET', `/cash/sessions?limit=${SESSIONS_MAX}`),
  ]);
  const x = report?.session;
  return {
    title: 'Caisse', file: 'caisse', landscape: true,
    subtitle: x ? `Caisse ouverte le ${at(x.openedAt)} par ${x.openedBy}` : 'Caisse fermée',
    facts: x && [['Fond de caisse', formatAmount(x.openingFloat)], ['Ventes', formatAmount(x.salesTotal)], ['Espèces', formatAmount(x.cashSales)], ['Carte', formatAmount(x.cardSales)],
      ['Entrées', formatAmount(x.cashIn)], ['Sorties', formatAmount(x.cashOut)], ['Retours', formatAmount(x.cashRefunds + x.cardRefunds)], ['Attendu en caisse', formatAmount(x.expectedCash)]],
    sections: [
      ...(report ? [
        {
          title: 'Entrées et sorties d’espèces de la caisse ouverte',
          columns: [text('Date'), text('Type'), text('Motif'), text('Utilisateur'), amount('Montant TND', false)],
          rows: report.movements.map((m) => [at(m.createdAt), m.kind === 'entree' ? 'Entrée' : 'Sortie', m.reason, m.userName, m.kind === 'entree' ? m.amount : -m.amount]),
        },
        { title: 'Ventes par caissier de la caisse ouverte', columns: [text('Caissier'), number('Ventes', true), amount('Total TND')], rows: report.byCashier.map((c) => [c.name, c.count, c.total]) },
      ] : []),
      {
        title: 'Sessions de caisse', note: sessions.length === SESSIONS_MAX ? `Les ${SESSIONS_MAX} sessions les plus récentes.` : undefined,
        columns: [number('N°'), text('Ouverture'), text('Ouverte par'), text('Clôture'), text('Clôturée par'), amount('Fond', false), number('Ventes', true), amount('Espèces'), amount('Carte'), amount('Total TND'), amount('Retours'), amount('Attendu', false), amount('Compté', false), amount('Écart')],
        rows: sessions.map((c) => [c.id, at(c.openedAt), c.openedBy, at(c.closedAt) ?? 'En cours', c.closedBy, c.openingFloat, c.salesCount, c.cashSales, c.cardSales, c.salesTotal, c.cashRefunds + c.cardRefunds, c.expectedCash, c.countedCash, c.difference]),
      },
    ],
  };
}

export function staffDoc(o: { monthLabel: string; employees: Employee[]; rows: MonthRow[]; entries: TimeEntry[]; leaves: Leave[] }): ReportDoc {
  const pay = (p: { payType: 'heure' | 'mois' }) => (p.payType === 'heure' ? 'À l’heure' : 'Au mois');
  return {
    title: 'Personnel', file: `personnel-${o.monthLabel.normalize('NFD').replace(/[^a-zA-Z0-9 ]/g, '').replace(/ /g, '-')}`, landscape: true, subtitle: `Heures et pointages : ${o.monthLabel}`,
    facts: [['Employés', String(o.employees.filter((e) => e.active).length)], ['Heures du mois', formatMinutes(o.rows.reduce((n, r) => n + r.minutes, 0))]],
    sections: [
      {
        title: `Heures du mois — ${o.monthLabel}`,
        columns: [text('Employé'), text('Poste'), number('Jours travaillés'), text('Heures'), ...LEAVE_KINDS.map((k) => number(`${LEAVE_LABELS[k]} (jours)`)), number('Départs à corriger'), text('Paie'), amount('Taux TND', false), amount('Estimation TND')],
        rows: o.rows.map((r) => [r.name, r.position, r.daysWorked, formatMinutes(r.minutes), ...LEAVE_KINDS.map((k) => r.leaveDays[k]), r.toFix, pay(r), r.payRate, r.estimate]),
      },
      {
        title: `Pointages — ${o.monthLabel}`,
        columns: [text('Employé'), text('Arrivée'), text('Départ'), text('Durée'), text('Corrigé'), text('Note')],
        rows: o.entries.map((e) => [e.employeeName, at(e.clockIn), at(e.clockOut) ?? (e.forgotten ? 'Oublié' : 'En cours'), e.clockOut ? formatMinutes(e.minutes) : null, e.corrected ? 'Oui' : 'Non', e.note]),
      },
      {
        title: 'Congés et absences', columns: [text('Employé'), text('Type'), text('Du'), text('Au'), text('Note')],
        rows: o.leaves.map((l) => [l.employeeName, LEAVE_LABELS[l.kind], day(l.fromDay), day(l.toDay), l.note]),
      },
      {
        title: 'Équipe', columns: [text('Employé'), text('Poste'), code('Téléphone'), text('Embauche'), text('Compte'), text('Paie'), amount('Taux TND', false), text('Statut'), text('Note')],
        rows: o.employees.map((e) => [e.name, e.position, e.phone, day(e.hiredOn), e.username, pay(e), e.payRate, e.active ? 'Présent' : 'Parti', e.note]),
      },
    ],
  };
}

const coefText = (c: number | null) => (c === null ? 'À configurer' : `× ${formatCoef(c)}`);
const fileMonth = (label: string) => label.normalize('NFD').replace(/[^a-zA-Z0-9 ]/g, '').replace(/ /g, '-');
const payRules = (s: PayrollSettings) => `Taux horaire normal = (salaire mensuel de base / ${s.weeksPerMonth}) / ${s.hoursPerDay}. Congé travaillé ${coefText(s.leaveCoef)}, jour de repos travaillé ${coefText(s.restCoef)}, au-delà de ${s.weeklyHours} h par semaine ${coefText(s.overtimeCoef)}. Journée non travaillée (absence, jour sans pointage${s.deductSick ? ', maladie' : ''}) = salaire / ${s.weeksPerMonth} / ${s.workDays.length}. Solde estimé = salaire de base + majorations + primes − avances − jours non travaillés, avant CNSS et impôts.`;

/** Paie du mois : un récapitulatif par employé (administrateur). */
export function payrollDoc(o: { monthLabel: string; settings: PayrollSettings; summaries: PaySummary[] }): ReportDoc {
  return {
    title: 'Paie', file: `paie-${fileMonth(o.monthLabel)}`, landscape: true, subtitle: `Récapitulatif de paie : ${o.monthLabel}`,
    facts: [['Employés', String(o.summaries.length)], ['Points à vérifier', String(o.summaries.reduce((n, s) => n + s.pending.length, 0))]],
    sections: [{
      title: `Paie — ${o.monthLabel}`, note: payRules(o.settings),
      columns: [text('Employé'), text('Paie'), amount('Salaire de base TND'), text('Heures travaillées'), text('Heures en congé'), text('Heures supplémentaires'), amount('Majorations TND'), amount('Primes TND'), amount('Avances TND'), amount('Solde estimé TND'), text('À vérifier')],
      rows: o.summaries.map((s) => [s.name, s.payType === 'mois' ? 'Au mois' : 'À l’heure', s.base, formatMinutes(s.minutes.worked), formatMinutes(s.minutes.leave), formatMinutes(s.minutes.overtime), s.additional, s.bonuses, s.advances, s.balance, s.pending.join(' ') || null]),
    }],
  };
}

/** Fiche de paie d'un employé : récapitulatif, majorations, planning, primes et avances, corrections. */
export function paySheetDoc(o: { monthLabel: string; summary: PaySummary; settings: PayrollSettings; weeks: PlanWeek[]; operations: PayOperation[]; corrections: HrCorrection[] }): ReportDoc {
  const s = o.summary;
  const span = (x: HrCorrection['before']) => (!x ? null : x.status ? DAY_STATUS_LABELS[x.status] : `${at(x.clockIn ?? null) ?? '?'} → ${at(x.clockOut ?? null) ?? 'en cours'}`);
  return {
    title: `Paie — ${s.name}`, file: `paie-${fileMonth(s.name)}-${fileMonth(o.monthLabel)}`, landscape: true, subtitle: `Période : ${o.monthLabel}`,
    facts: [['Salaire de base', s.base === null ? '—' : `${formatAmount(s.base)} TND`], ['Taux horaire', s.hourlyRate === null ? '—' : `${formatAmount(s.hourlyRate)} TND`], ['Solde estimé', s.balance === null ? '—' : `${formatAmount(s.balance)} TND`]],
    sections: [
      {
        title: 'Récapitulatif', note: payRules(o.settings), columns: [text('Élément'), text('Valeur'), amount('Montant TND', false)],
        rows: [
          ['Salaire de base', s.payType === 'mois' ? 'Au mois' : `${formatMinutes(s.minutes.worked)} à l’heure`, s.base],
          ['Heures travaillées', formatMinutes(s.minutes.worked), null],
          ['Couvertes par le salaire de base', formatMinutes(s.minutes.covered), null],
          ['Hors planning', formatMinutes(s.minutes.outside), null],
          ['Travaillées pendant un congé', formatMinutes(s.minutes.leave), null],
          ['Travaillées un jour de repos', formatMinutes(s.minutes.rest), null],
          ['Jours de congé / maladie / absence', `${s.leaveDays} / ${s.sickDays} / ${s.absenceDays}`, null],
          ['Jours non travaillés retirés', `${s.deduction.absence + s.deduction.unverified + s.deduction.sick} × ${s.deduction.dayValue === null ? '—' : formatAmount(s.deduction.dayValue)}`, s.deduction.amount ? -s.deduction.amount : null],
          ['Heures supplémentaires', formatMinutes(s.minutes.overtime), null],
          ...s.lines.map((l): ReportCell[] => [l.label, `${formatMinutes(l.minutes)} ${coefText(l.coef)}${l.provisional ? ' (provisoire)' : ''}`, l.amount]),
          ['Primes', null, s.bonuses],
          ['Avances déjà remises', null, s.advances === 0 ? 0 : -s.advances],
          ['Solde estimé', null, s.balance],
          ...s.pending.map((p): ReportCell[] => ['À vérifier', p, null]),
        ],
      },
      {
        title: 'Planning et présence', columns: [text('Jour'), text('Prévu'), text('Pointages'), text('Heures'), text('Dont supplémentaires'), text('Présence réelle'), text('Motif')],
        rows: o.weeks.flatMap((w) => w.days).filter((d) => d.inPeriod).map((d) => [
          day(d.day), PLANNED_LABELS[d.planned], d.entries.map((e) => `${at(e.clockIn)} → ${at(e.clockOut) ?? (e.forgotten ? 'oublié' : 'en cours')}`).join(' ; ') || null,
          d.minutes ? formatMinutes(d.minutes) : null, d.overtimeMinutes ? formatMinutes(d.overtimeMinutes) : null, PRESENCE_LABELS[d.presence], d.mark?.reason ?? null]),
      },
      {
        title: 'Primes et avances', columns: [text('Date'), text('Type'), amount('Montant TND', false), text('Motif ou note'), text('Enregistré par'), text('État')],
        rows: o.operations.map((x) => [day(x.day), PAY_KIND_LABELS[x.kind], x.amount, x.reason, x.userName, x.voidedAt ? `${x.replacedById ? 'Corrigée' : 'Annulée'} : ${x.voidReason}` : 'Comptée']),
      },
      {
        title: 'Corrections', columns: [text('Quand'), text('Journée'), text('Correction'), text('Avant'), text('Après'), text('Motif'), text('Par')],
        rows: o.corrections.map((c) => [at(c.createdAt), day(c.day), CORRECTION_LABELS[c.action], span(c.before), span(c.after), c.reason, c.userName]),
      },
    ],
  };
}

/** Clients du Club : réservé au responsable (le serveur refuse les autres comptes). */
export async function customersDoc(q: string, only: string, filterLabel: string | null): Promise<ReportDoc> {
  const PAGE = 200;
  const list: ClubCustomer[] = [];
  for (;;) {
    const r = await call<{ customers: ClubCustomer[]; total: number }>('POST', '/club/search', { q, only, sort: 'prenom', limit: PAGE, offset: list.length });
    list.push(...r.customers);
    if (r.customers.length < PAGE) break;
  }
  return {
    title: 'Clients du Club', file: 'club-clients', landscape: true, subtitle: filters(filterLabel, q), facts: [['Clients', String(list.length)], ['Acceptent des messages', String(list.filter((c) => c.channels.length).length)]],
    sections: [{
      title: 'Liste des clients',
      columns: [text('Prénom'), code('Téléphone'), text('Email'), text('Ville ou quartier'), text('Anniversaire'), amount('Achats nets TND'), number('Visites', true), text('Dernière visite'), number('Points'), number('Récompenses reçues', true), text('Messages acceptés')],
      rows: list.map((c) => [c.firstName, c.phone, c.email, c.area, c.birthDay ? `${String(c.birthDay).padStart(2, '0')}/${String(c.birthMonth).padStart(2, '0')}` : null, c.net, c.visits, at(c.lastVisitAt),
        Math.max(0, pointsOf(c.balance)), c.rewardsUsed, c.channels.map((k) => CHANNEL_LABELS[k]).join(', ') || 'Aucun']),
      note: 'Écrivez uniquement aux clients qui ont accepté, et par le canal qu’ils ont choisi.',
    }],
  };
}

/** Aucun mot de passe : le serveur ne les envoie jamais. */
export function usersDoc(list: UserSummary[], sessions: AuthSession[], filterLabel: string | null, q: string): ReportDoc {
  return {
    title: 'Utilisateurs', file: 'utilisateurs', landscape: true, subtitle: filters(filterLabel, q), facts: [['Comptes', String(list.length)], ['Connexions ouvertes', plural(sessions.length, 'session')]],
    sections: [
      {
        title: 'Comptes', columns: [text('Nom'), text('Identifiant'), text('Rôle'), text('Autorisations'), text('Statut'), text('Créé le'), text('Dernière activité'), number('Ventes', true)],
        rows: list.map((u) => [u.displayName, u.username, ROLE_LABELS[u.role], u.role === 'admin' ? 'Tous les droits' : GRANTS.filter((g) => can(u, g.perm)).map((g) => g.label).join(', '),
          u.active ? 'Actif' : 'Désactivé', at(u.createdAt), at(u.lastSeenAt) ?? 'Jamais connecté', u.salesCount]),
      },
      {
        title: 'Sessions ouvertes', columns: [text('Utilisateur'), text('Rôle'), text('Poste'), text('Connecté depuis'), text('Dernière activité')],
        rows: sessions.map((x) => [x.userName, ROLE_LABELS[x.role], x.station, at(x.createdAt), at(x.lastSeenAt)]),
      },
    ],
  };
}
