// Paie d'un caissier sur un mois complet, dans la vraie application (version autonome, sans Internet) :
// semaine de 50 h, dimanche travaillé, jour de maladie, congé, réglages, détail du calcul, vue du caissier.
//   npm run build:local -w @jarmonie/desktop && node apps/desktop/e2e/paie.mjs [dossier des captures]
import { _electron as electron } from 'playwright-core';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const shots = resolve(process.argv[2] ?? join(root, 'docs/captures/paie'));
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'jm-paie-'));
const userData = join(tmp, 'poste');
const netLog = join(tmp, 'reseau.log');
writeFileSync(netLog, '');

const results = [];
const check = (name, expected, actual) => {
  const ok = String(expected) === String(actual);
  results.push({ name, expected: String(expected), actual: String(actual), ok });
  console.log(`${ok ? '✔' : '✘'} ${name} — attendu ${expected}, obtenu ${actual}`);
};
const shot = async (target, file) => { await (target.screenshot ? target : win).screenshot({ path: join(shots, file) }); };

const app = await electron.launch({
  args: ['-r', join(root, 'apps/desktop/e2e/no-network.cjs'), `--user-data-dir=${userData}`, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', join(root, 'apps/desktop')],
  env: { ...process.env, JARMONIE_USER_DATA: userData, JM_NET_LOG: netLog },
});
const win = await app.firstWindow();
try {
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.unmaximize(); b.setContentSize(1366, 860); });
  // Premier démarrage : compte du propriétaire, puis connexion.
  await win.waitForSelector('text=Compte du propriétaire');
  await win.fill('input[name=displayName]', 'Patron');
  await win.fill('input[name=username]', 'patron');
  await win.fill('input[name=password]', 'Cafe-2026');
  await win.fill('input[name=again]', 'Cafe-2026');
  await win.locator('button.btn-primary').click();
  await win.waitForSelector('text=Ouverture de session');
  const login = async (user, pw) => {
    await win.fill('input[autocomplete=username]', user);
    await win.fill('input[type=password]', pw);
    await win.keyboard.press('Enter');
  };
  await login('patron', 'Cafe-2026');
  await win.waitForSelector('.nav-item');
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.unmaximize(); b.setContentSize(1366, 860); });
  // Les notifications ne doivent pas cacher les captures.
  await win.addStyleTag({ content: '.toasts, .toast { display: none !important; }' });
  await win.waitForTimeout(400);

  const req = (m, p, b) => win.evaluate(([m, p, b]) => window.jarmonie.api.request(m, p, b), [m, p, b]).then((r) => r.data);
  const nav = (label) => win.locator('.nav-item', { hasText: label }).click();
  const nov = (d) => `2026-11-${String(d).padStart(2, '0')}`;
  const shift = (id, d, from, to) => req('POST', '/hr/entries', { employeeId: id, clockIn: `${nov(d)}T${from}:00+01:00`, clockOut: `${nov(d)}T${to}:00+01:00` });

  // Caissier Amine : salaire 1 200 TND par mois → une heure = 1 200 ÷ 4 ÷ 8 = 37,500 TND.
  const { user } = await req('POST', '/users', { username: 'amine', displayName: 'Amine Caissier', role: 'caissier', password: 'Amine-2026' });
  const { employee } = await req('POST', '/hr/employees', { name: 'Amine Caissier', userId: user.id, position: 'Caissier', payType: 'mois', payRate: 1_200_000, hiredOn: '2026-11-01' });
  const id = employee.id;

  // Semaine 1 (2 → 8 nov.) : lundi → vendredi 8 h, samedi 08:00 → 19:00 = 10 h. Total 50 h.
  for (const d of [2, 3, 4, 5, 6]) await shift(id, d, '08:00', '17:00');
  await shift(id, 7, '08:00', '19:00');
  // Semaine 2 (9 → 15 nov.) : lundi → samedi 8 h = 48 h ; le dimanche 15 est saisi plus bas, dans l'écran.
  for (const d of [9, 10, 11, 12, 13, 14]) await shift(id, d, '08:00', '17:00');
  // Semaine 3 (16 → 22 nov.) : lundi → jeudi 8 h ; vendredi 20 malade (écran) ; samedi 21 pas venu ; dimanche 22 08:00 → 12:00.
  for (const d of [16, 17, 18, 19]) await shift(id, d, '08:00', '17:00');
  await shift(id, 22, '08:00', '12:00');
  // Semaine 4 (23 → 29 nov.) : congé lundi 23 et mardi 24, puis mercredi → samedi 8 h. Lundi 30 : 8 h.
  await req('POST', '/hr/leaves', { employeeId: id, kind: 'conge', fromDay: nov(23), toDay: nov(24), note: 'Congé annuel' });
  for (const d of [25, 26, 27, 28, 30]) await shift(id, d, '08:00', '17:00');

  // Réglages : heures supplémentaires × 1,25 (jour de repos × 1,5 et congé × 1,5 par défaut).
  await nav('Personnel');
  await win.locator('.seg button', { hasText: 'Paie' }).click();
  for (let i = 0; i < 24 && (await win.locator('.month-nav strong').innerText()).toLowerCase() !== 'novembre 2026'; i++) await win.locator('button[aria-label="Mois précédent"]').click();
  await win.locator('button', { hasText: 'Réglages' }).first().click();
  await win.fill('.modal input[name=overtimeCoef]', '1,25');
  check('Réglages : jour de repos travaillé payé ×', '1,5', await win.inputValue('.modal input[name=restCoef]'));
  await win.waitForTimeout(200);
  await shot(win.locator('.modal'), '01-reglages.png');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });

  // Fiche d'Amine.
  await win.locator('.pay-person[aria-label="Fiche de Amine Caissier"]').click();
  await win.waitForSelector('.pay-hero');
  const day = (label) => win.locator('.pay-day', { hasText: label });

  // Dimanche 15 : présent, journée normale (jour de repos).
  await day('dimanche 15 novembre').locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal .pay-method', { hasText: 'Présent' }).click();
  await win.locator('.modal button', { hasText: 'Journée normale' }).click();
  const hint = await win.locator('.modal .field-hint', { hasText: 'pause' }).innerText();
  check('Dimanche : la fenêtre annonce le paiement × 1,5', 'oui', hint.includes('jour de repos') && hint.includes('1,5') ? 'oui' : hint);
  await win.locator('.modal .chip', { hasText: 'Oubli de pointage' }).click();
  await win.waitForTimeout(200);
  await shot(win.locator('.modal'), '02-dimanche-travaille.png');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });

  // Vendredi 20 : malade.
  await day('vendredi 20 novembre').locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal .pay-method', { hasText: 'Malade' }).click();
  await win.locator('.modal .chip', { hasText: 'Absence justifiée' }).click();
  await win.waitForTimeout(200);
  await shot(win.locator('.modal'), '03-jour-malade.png');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  // Samedi 21 : pas venu, sans prévenir.
  check('Samedi 21 sans pointage : signalé « Pas de pointage » avant d’être qualifié', 'oui', (await day('samedi 21 novembre').innerText()).includes('Pas de pointage') ? 'oui' : 'non');
  const auto = (await req('GET', `/hr/pay/employees/${id}?month=2026-11`)).summary.deduction;
  check('Samedi 21 sans pointage : retiré automatiquement (50,000)', '1 · 50000', `${auto.unverified} · ${auto.amount}`);
  await win.locator('.page-body').evaluate((el) => el.scrollTo(0, 0));
  await win.waitForTimeout(300);
  await shot(win, '09-retenue-automatique.png');
  await day('samedi 21 novembre').locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal .pay-method', { hasText: 'Absent' }).click();
  await win.locator('.modal .chip', { hasText: 'Absence non justifiée' }).click();
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForTimeout(500);

  // Valeurs calculées par le serveur.
  const { summary: s } = await req('GET', `/hr/pay/employees/${id}?month=2026-11`);
  const line = (k) => s.lines.find((l) => l.key === k);
  const plan = await req('GET', `/hr/plan?employeeId=${id}&month=2026-11`);
  const week = (monday) => plan.weeks.find((w) => w.monday === monday);
  const h = (m) => `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`;
  check('Semaine 1 : total', '50 h', h(week(nov(2)).minutes));
  check('Semaine 1 : heures en plus des 48 h', '2 h', h(week(nov(2)).overtimeMinutes));
  check('Semaine 2 : total (avec le dimanche)', '56 h', h(week(nov(9)).minutes));
  check('Semaine 2 : heures en plus des 48 h (le dimanche)', '8 h', h(week(nov(9)).overtimeMinutes));
  check('Semaine 3 : total', '36 h', h(week(nov(16)).minutes));
  check('Semaine 4 : total', '32 h', h(week(nov(23)).minutes));
  check('Heures supplémentaires × 1,25 (2 h × 37,500 × 1,25)', 93_750, line('hs')?.amount);
  check('Dimanche 15 au-delà des 48 h × 1,5 (8 h × 37,500 × 1,5)', 450_000, line('repos_hs')?.amount);
  check('Dimanche 22 dans les 48 h : majoration seule (4 h × 37,500 × 0,5)', 75_000, line('repos')?.amount);
  check('Jours de maladie', 1, s.sickDays);
  check('Jours de congé', 2, s.leaveDays);
  check('Jours d’absence', 1, s.absenceDays);
  check('Plus rien à vérifier (hors rappel maladie / absence)', 0, s.unverifiedDays);
  check('Heures travaillées un jour de repos', '12 h', h(s.minutes.rest));
  check('Samedi 21 absent : une journée retirée (1 200 ÷ 4 ÷ 6)', 50_000, s.deduction.amount);
  check('Total à payer (1 200 + 93,750 + 450 + 75 − 50)', 1_768_750, s.balance);

  // Captures : en-tête, chaque semaine, détail du calcul.
  await win.locator('.page-body').evaluate((el) => el.scrollTo(0, 0));
  await win.waitForTimeout(300);
  await shot(win, '04-fiche-paie.png');
  check('En-tête : heures supplémentaires et majorées (2 + 8 + 4)', 'oui', (await win.locator('.pay-hero').innerText()).includes('majorées (14 h)') ? 'oui' : (await win.locator('.pay-hero').innerText()).replace(/\s+/g, ' '));
  const weeks = win.locator('.pay-week');
  for (let i = 0; i < Math.min(5, await weeks.count()); i++) {
    const w = weeks.nth(i);
    if (!(await w.innerText()).includes('novembre')) continue;
    await w.scrollIntoViewIfNeeded();
    await shot(w, `05-semaine-${i}.png`);
  }
  const details = win.locator('.pay-details', { hasText: 'Comment le montant est calculé' });
  await details.locator('summary').click();
  await details.scrollIntoViewIfNeeded();
  await win.waitForTimeout(300);
  await shot(details, '06-calcul.png');
  await shot(win, '07-calcul-page.png');

  // Onglet Congés : les jours marqués dans la fiche de paie y figurent, à côté du congé saisi dans l'onglet.
  await win.locator('.page-head button', { hasText: 'Retour' }).click();
  await win.locator('.seg button', { hasText: 'Congés' }).click();
  await win.waitForSelector('.table tbody tr');
  const rows = await win.locator('.table tbody tr').allInnerTexts();
  const has = (kind, from, to) => rows.some((r) => r.includes('Amine') && r.includes(kind) && r.includes(from) && r.includes(to));
  check('Onglet Congés : congé du 23 au 24 (saisi dans l’onglet)', 'oui', has('Congé', '23 nov. 2026', '24 nov. 2026') ? 'oui' : rows.join(' | '));
  check('Onglet Congés : maladie du vendredi 20 (marquée dans la paie)', 'oui', has('Maladie', '20 nov. 2026', '20 nov. 2026') ? 'oui' : rows.join(' | '));
  check('Onglet Congés : absence du samedi 21 (marquée dans la paie)', 'oui', has('Absence', '21 nov. 2026', '21 nov. 2026') ? 'oui' : rows.join(' | '));
  await win.waitForTimeout(300);
  await shot(win, '07-conges.png');

  // Vue du caissier : « Mon salaire ».
  await win.locator('.nav-user').click();
  await win.locator('.user-menu button', { hasText: 'Se déconnecter' }).click();
  await win.waitForSelector('text=Ouverture de session');
  await login('amine', 'Amine-2026');
  await win.waitForSelector('.nav-item');
  await win.locator('.nav-user').click();
  await win.locator('.menu-link', { hasText: 'Mon salaire' }).click();
  await win.waitForSelector('.modal .month-nav');
  for (let i = 0; i < 24 && (await win.locator('.modal .month-nav strong').innerText()).toLowerCase() !== 'novembre 2026'; i++) await win.locator('.modal button[aria-label="Mois précédent"]').click();
  await win.waitForSelector('.modal .pay-week');
  await win.waitForTimeout(400);
  await shot(win.locator('.modal'), '08-vue-caissier.png');
  const mine = await win.locator('.modal').innerText();
  check('Vue du caissier : il voit son jour de maladie et son dimanche', 'oui', mine.includes('Malade') && mine.includes('jour de repos travaillé') ? 'oui' : 'non');
} catch (e) {
  results.push({ name: 'Interrompu', expected: '', actual: String(e.message).split('\n')[0], ok: false });
  console.log('✘ Interrompu :', e.message);
  await win.screenshot({ path: join(shots, 'erreur.png') }).catch(() => undefined);
} finally {
  writeFileSync(join(shots, 'resultats.json'), JSON.stringify(results, null, 1));
  await app.close().catch(() => undefined);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} vérifications réussies — captures : ${shots}`);
  process.exitCode = failed ? 1 : 0;
}
