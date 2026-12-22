// Club Jar'Monie de bout en bout : responsable et caissier dans deux applications Electron, schéma PostgreSQL jetable.
//   npm run build:api && npm run build:desktop && node apps/desktop/e2e/club.mjs   (nécessite TEST_DATABASE_URL)
import { _electron as electron } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Sans argument : les deux moitiés indépendantes (caisse, messages) tournent en même temps, chacune avec son serveur et son schéma.
const part = process.argv[2];
if (!part) {
  const codes = await Promise.all(['caisse', 'messages'].map((x) => new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), x]);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => { console.log(`— ${x}\n${out}`); done(code); });
  })));
  process.exit(codes.some(Boolean) ? 1 : 0);
}
process.loadEnvFile(join(root, 'apps/api/.env'));
const DB = process.env.TEST_DATABASE_URL.replace(/sslmode=require/, 'sslmode=verify-full');
const schema = `jm_e2e_${randomBytes(3).toString('hex')}`;
const PORT = part === 'caisse' ? 8796 : 8797, PASSWORD = 'Demo-2026';
let ok = 0, ko = 0;
const check = (name, good, extra = '') => { good ? ok++ : ko++; console.log(`${good ? '✔' : '✘'} ${name}${!good && extra ? ' — ' + extra : ''}`); };

const db = new pg.Client({ connectionString: DB });
await db.connect();
await db.query(`CREATE SCHEMA ${schema}`);
const env = { ...process.env, NODE_ENV: 'production', DATABASE_URL: DB, DATABASE_SCHEMA: schema, PORT: String(PORT), JWT_SECRET: randomBytes(32).toString('hex'), UPLOADTHING_TOKEN: '', GMAIL_SCRIPT_URL: 'https://script.google.com/macros/s/SECRET/exec', BREVO_API_KEY: 'cle-fictive', BREVO_SMS_SENDER: 'JarMonie', LOG_LEVEL: 'warn' };
const cwd = join(root, 'apps/api');
const node = (file, args = [], extra = {}) => execFileSync(process.execPath, [file, ...args], { cwd, env: { ...env, ...extra } }).toString();
let api;
const apps = [], dirs = [];
try {
  node('dist/scripts/migrate.mjs');
  node('dist/scripts/seed.mjs');
  node('dist/scripts/create-user.mjs', ['--username', 'patron', '--name', 'Patron', '--role', 'admin'], { NEW_USER_PASSWORD: PASSWORD });
  node('dist/scripts/create-user.mjs', ['--username', 'leila', '--name', 'Leila', '--role', 'caissier'], { NEW_USER_PASSWORD: PASSWORD });
  await db.query(`UPDATE ${schema}.products SET price_millimes = 10000, stock = 500`);
  // Services d'envoi simulés : aucun vrai message ne part pendant l'essai. Un numéro finissant par 999 est refusé.
  const stubDir = mkdtempSync(join(tmpdir(), 'jm-envoi-'));
  dirs.push(stubDir);
  const outbox = join(stubDir, 'envois.jsonl');
  writeFileSync(outbox, '');
  writeFileSync(join(stubDir, 'stub.mjs'), `import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, init) => {
  const body = init.body ? JSON.parse(init.body) : null;
  await new Promise((r) => setTimeout(r, 400));
  if (body?.recipient?.endsWith('999')) return new Response(JSON.stringify({ message: 'invalid phone number' }), { status: 400 });
  if (body) appendFileSync(${JSON.stringify(outbox)}, JSON.stringify({ url: String(url), body }) + '\\n');
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};`);
  const outgoing = () => readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  api = spawn(process.execPath, ['--import', pathToFileURL(join(stubDir, 'stub.mjs')).href, 'dist/src/server.mjs'], { cwd, env, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/sync`)).ok) break; } catch { /* attente */ } await new Promise((r) => setTimeout(r, 300)); }

  const open = async (user) => {
    const dir = mkdtempSync(join(tmpdir(), 'jm-club-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ apiUrl: `http://localhost:${PORT}` }));
    const app = await electron.launch({ args: [`--user-data-dir=${dir}`, join(root, 'apps/desktop')], env: { ...process.env, JARMONIE_USER_DATA: dir } });
    apps.push(app);
    const w = await app.firstWindow();
    w.jmApp = app;
    w.setDefaultTimeout(15000);
    w.on('pageerror', (e) => check('Aucune erreur dans la page', false, e.message));
    await w.waitForSelector('text=Ouverture de session');
    await w.fill('input[autocomplete=username]', user);
    await w.fill('input[type=password]', PASSWORD);
    await w.keyboard.press('Enter');
    await w.waitForSelector('.product');
    return w;
  };
  const call = async (w, m, p, b) => { const r = await w.evaluate(([m, p, b]) => window.jarmonie.api.request(m, p, b), [m, p, b]); return r.data ?? r; };
  const nav = (w, t) => w.locator('.nav-item', { hasText: t }).first().click();
  const btn = (w, t) => w.locator('button', { hasText: t }).last();
  const shot = async (w, name) => { await w.waitForTimeout(350); await w.screenshot({ path: join(root, `docs/captures/${name}.png`) }); };
  const tab = (w, t) => w.locator('.page-body > .toolbar').first().locator('button', { hasText: t }).click();
  const text = (w, sel) => w.locator(sel).first().innerText();
  const [a, c] = await Promise.all([open('patron'), open('leila')]);
  const [, mm, dd] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date()).split('-').map(Number);
  if (part === 'caisse') {
  await call(c, 'POST', '/cash/open', { openingFloat: 100000 });
  await btn(c, 'Client du Club').waitFor();

  // ---------- Inscription à la caisse ----------
  await c.waitForTimeout(500);
  await c.keyboard.press('F6');
  await c.fill('[name=club-phone]', '20 123');
  await c.keyboard.press('Enter');
  check('Numéro incomplet refusé', await c.locator('.modal .notice.danger').isVisible());
  await c.fill('[name=club-phone]', '20 123 456');
  await c.keyboard.press('Enter');
  await c.waitForSelector('text=Aucune fiche pour le 20 123 456');
  await btn(c, 'Créer sa fiche').click();
  await btn(c, 'Ajouter anniversaire').click();
  check('Accords décochés par défaut', (await c.locator('.consent input:checked').count()) === 0 && (await c.locator('.consent input').count()) === 3);
  await c.fill('[name=firstName]', 'Amel');
  await c.fill('[name=area]', 'La Marsa');
  await c.selectOption('[name=birthMonth]', String(mm));
  await c.selectOption('[name=birthDay]', String(dd));
  await shot(c, '55-club-inscription');
  await btn(c, 'Inscrire le client').click();
  await c.waitForSelector('.points-hero');
  await btn(c, 'Continuer la vente').click();
  check('Client affiché dans la vente', /Amel · 0 points/.test(await text(c, '.club-bar')));

  const sell = async (w, qty, { finish = true, before } = {}) => {
    await w.locator('.product').first().click();
    await w.locator('.cart-line .qty input').first().fill(String(qty));
    await w.keyboard.press('Tab');
    await w.locator('.btn-checkout').click();
    if (before) await before();
    await btn(w, 'Valider l’encaissement').waitFor();
    await w.locator('.modal .quick-cash .btn').first().click();
    await btn(w, 'Valider l’encaissement').click();
    await btn(w, 'Nouvelle vente').waitFor();
    const out = await w.locator('body').innerText();
    if (finish) await btn(w, 'Nouvelle vente').click();
    return out;
  };
  const client = async (w, phone) => { await w.keyboard.press('F6'); await w.fill('[name=club-phone]', phone); await w.keyboard.press('Enter'); await btn(w, 'Continuer la vente').click(); };

  // ---------- 280 DT, retour de 40 DT, puis 300 DT nets ----------
  let out = await sell(c, 28);
  check('280 DT : points gagnés, palier non atteint', /\+280 points/.test(out) && !/a gagné un cadeau/.test(out));
  check('Vente terminée : le client est retiré', /Client du Club/.test(await text(c, '.club-bar')));
  check('Caissier : pas de menu Club', (await c.locator('.nav-item', { hasText: 'Club' }).count()) === 0);
  await nav(c, 'Historique');
  await c.locator('.table tbody tr').first().click();
  await btn(c, 'Réimprimer').waitFor();
  check('Caissier sans autorisation : pas de bouton Retour', (await c.locator('button', { hasText: 'Enregistrer un retour' }).count()) === 0);
  await nav(c, 'Vente');

  await nav(a, 'Historique');
  await a.locator('.table tbody tr').first().click();
  await btn(a, 'Enregistrer un retour').click();
  await a.locator('.return-lines input').first().fill('4');
  await btn(a, 'Article rendu').click();
  await shot(a, '56-retour-ticket');
  await btn(a, 'Rembourser 40,000 TND').click();
  await a.waitForSelector('.toast >> text=Retour enregistré');
  await a.waitForSelector('.table .badge >> text=40,000');
  check('Retour visible dans l’historique', true);
  await shot(a, '57-historique-retour');

  await client(c, '20123456');
  check('Cumul net après retour : 240 DT', /6 DT de remise possible/.test(await text(c, '.club-bar')));
  out = await sell(c, 5);
  check('290 DT nets : palier non atteint (retour déduit)', !/a gagné un cadeau/.test(out));
  await client(c, '20123456');
  out = await sell(c, 1, { finish: false });
  check('300 DT nets : la caisse signale la récompense', /Amel a gagné un cadeau/.test(out));
  await a.waitForSelector('.toast >> text=Amel a gagné un cadeau');
  check('Responsable prévenu tout de suite, sur un autre écran', true);
  await shot(c, '58-palier-atteint');
  await btn(c, 'Nouvelle vente').click();
  await client(c, '20123456');
  out = await sell(c, 1);
  check('Vente suivante : plus aucun signal', !/a gagné un cadeau/.test(out));

  // ---------- Validation par le responsable ----------
  await a.locator('.nav-item', { hasText: 'Club' }).locator('.nav-badge').waitFor();
  await a.locator('.nav-alerts').click();
  await a.waitForSelector('.alert-row[data-kind=cadeau]');
  check('Cloche : cadeau à choisir', /Amel a gagné un cadeau/.test(await text(a, '.stock-alerts')));
  await shot(a, '73-notifications');
  await a.locator('.alert-row[data-kind=cadeau]').click();
  await a.waitForSelector('.todo-list [data-gold]');
  check('À faire : un seul cadeau à choisir', (await a.locator('.todo-list li').count()) === 1);
  await shot(a, '59-club-a-faire');
  await btn(a, 'Choisir le cadeau').click();
  await a.locator('.quick-gifts button', { hasText: '15 DT' }).click();
  await shot(a, '71-club-choisir-cadeau');
  await btn(a, 'Offrir ce cadeau').click();
  await a.waitForSelector('text=Rien à faire');
  check('Cadeau choisi : plus rien à faire', true);
  await tab(a, 'Cadeaux');
  await a.waitForSelector('.table .badge >> text=À annoncer au client');

  await client(c, '20123456');
  check('Caisse : récompense prête', /Cadeau fidélité \(−15 DT\)/.test(await text(c, '.club-bar')));
  await c.keyboard.press('F6');
  await c.waitForSelector('.reward-list');
  await shot(c, '60-club-fiche-caisse');
  await btn(c, 'Client prévenu').click();
  await c.waitForSelector('.reward-list >> text=Le client est prévenu');
  await btn(c, 'Continuer la vente').click();
  out = await sell(c, 5, { before: async () => {
    await c.locator('.coupon', { hasText: 'Utiliser ses points' }).click();
    await c.waitForSelector('.amount-due, .modal >> text=dont remise');
    check('Points : remise de 9 DT (3 × 3 DT)', /−9,000/.test(await c.locator('.modal').innerText()), await c.locator('.modal').innerText());
    await c.locator('.coupon', { hasText: 'Cadeau fidélité' }).click();
    check('Une seule remise à la fois', (await c.locator('.coupon[aria-pressed=true]').count()) === 1);
    await shot(c, '61-club-encaissement');
  } });
  check('Récompense utilisée : 35 DT payés', /35,000/.test(out));
  await client(c, '20123456');
  await c.keyboard.press('F6');
  await c.waitForSelector('text=Déjà reçu');
  check('Cadeau utilisé : ses 300 points sont retirés (310 − 300 + 35)', /^45/.test(await text(c, '.points-hero')), await text(c, '.points-hero'));
  check('Récompense utilisée une seule fois', (await c.locator('.reward-list').count()) === 0);
  await btn(c, 'Retirer de la vente').click();
  await c.keyboard.press('Escape');

  // Sans accord : la récompense est gardée, mais aucune campagne ne peut lui être adressée.
  const { campaign } = await call(a, 'POST', '/club/campaigns', { name: 'Test', occasion: 'offre', channels: ['whatsapp', 'sms'], subject: null, body: 'Bonjour {prenom}', sendOn: '2099-01-01' });
  const { audience: none } = await call(a, 'GET', `/club/campaigns/${campaign.id}/audience`);
  check('Client sans accord : absent de toute campagne', none.length === 0);
  // ---------- Caisse et revenus avec retour ----------
  await nav(a, 'Revenus');
  await a.waitForSelector('text=1 retour');
  check('Revenus : retours et net affichés', true);
  await nav(c, 'Caisse');
  await c.waitForSelector('text=Retours (1)');
  check('Caisse : retour déduit des espèces', true);
  await shot(c, '69-caisse-retours');
  } else {
  // ---------- Campagne : Amel n'a rien accepté, Yassine accepte WhatsApp ----------
  await call(a, 'POST', '/club/customers', { firstName: 'Amel', phone: '20123456', area: 'La Marsa', birthDay: dd, birthMonth: mm });
  await nav(a, 'Club');
  await call(a, 'POST', '/club/customers', { firstName: 'Yassine', phone: '22333444', channels: ['whatsapp'], birthDay: dd, birthMonth: mm });
  await call(a, 'POST', '/club/customers', { firstName: 'Rim', phone: '55666777', channels: ['whatsapp'] });
  await tab(a, 'Messages');
  await btn(a, 'Nouveau message').click();
  await btn(a, 'Choisir les clients').click();
  check('Texte à compléter : on ne peut pas continuer', /Remplissez la case « Quel produit \? »/.test(await a.locator('.modal .notice.danger').innerText()));
  await a.locator('.modal .chip', { hasText: 'Offre' }).click();
  await a.fill('[name=blank-0]', '−20 % sur les confitures');
  await a.fill('[name=blank-1]', '2099-12-31');
  check('Offre : deux cases à remplir, message complété tout seul', /−20 % sur les confitures, jusqu’au 31 décembre 2099\./.test(await a.locator('.modal .bubble').innerText()), await a.locator('.modal .bubble').innerText());
  await shot(a, '62-club-message');
  await btn(a, 'Choisir les clients').click();
  await a.waitForSelector('.audience li');
  check('Offre : choix des clients juste après', /−20 % sur les confitures/.test(await a.locator('.modal .bubble').innerText()));
  await btn(a, 'Changer le texte').click();
  check('Texte complété gardé', /−20 % sur les confitures/.test(await a.inputValue('[name=body]')));
  await a.locator('[name=body]').fill('');
  await a.locator('.modal .chip', { hasText: 'Aïd' }).click();
  await btn(a, 'Choisir les clients').click();
  await a.waitForSelector('.audience li');
  const audience = await a.locator('.audience').innerText();
  check('Client sans accord : absent des destinataires', !/Amel/.test(audience) && /Yassine/.test(audience) && /Rim/.test(audience), audience);
  await shot(a, '63-club-destinataires');
  await btn(a, 'Envoyer à 2 clients').click();
  await a.waitForSelector('text=(1 sur 2)');
  // Rim se désinscrit avant l'envoi.
  await call(c, 'POST', '/club/unsubscribe', { phone: '55666777' });
  await a.keyboard.press('Escape');
  await btn(a, 'Fermer').click();
  await tab(a, 'À faire');
  await a.locator('.todo-list li', { hasText: 'Message à envoyer' }).waitFor();
  check('À faire : message et anniversaire du jour', (await a.locator('.todo-list li').count()) === 2 && /Anniversaire : Yassine/.test(await a.locator('.todo-list').innerText()), await a.locator('.todo-list').innerText());
  await shot(a, '72-club-a-faire-messages');
  await a.locator('.todo-list li', { hasText: 'Message à envoyer' }).locator('button').click();
  await a.waitForSelector('text=Ouvrir dans WhatsApp');
  check('Désinscrite avant l’envoi : exclue', /Yassine/.test(await a.locator('.modal').innerText()));
  await a.jmApp.evaluate(({ shell }) => { shell.openExternal = async (u) => { globalThis.jmOpened = u; }; });
  await btn(a, 'Ouvrir dans WhatsApp').click();
  await a.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /C’est envoyé/.test(b.innerText) && !b.disabled));
  const link = await a.jmApp.evaluate(() => globalThis.jmOpened);
  check('WhatsApp ouvert avec le message prérempli', link.startsWith('https://wa.me/21622333444?text=') && decodeURIComponent(link).includes('Bonjour Yassine') && decodeURIComponent(link).includes('dites-le-nous'), link);
  const refused = await a.evaluate(() => window.jarmonie.messages.open('https://example.com/'));
  check('Autre adresse : ouverture refusée', refused.ok === false);
  await shot(a, '64-club-envoi');
  await btn(a, 'C’est envoyé').click();
  await a.waitForSelector('.modal .badge >> text=Envoyé');
  check('Suivi : envoyé et désinscrit', /Désinscrit/.test(await a.locator('.modal').innerText()));
  await btn(a, 'Fermer').click();

  await tab(a, 'Anniversaires');
  await a.waitForSelector('.table >> text=Yassine');
  const amel = await a.locator('.table tr', { hasText: 'Amel' }).innerText();
  check('Anniversaire sans accord : aucun message possible', /N’accepte pas/.test(amel) && !/Souhaiter/.test(amel));
  check('Anniversaire avec accord : message prêt', /Souhaiter/.test(await a.locator('.table tr', { hasText: 'Yassine' }).innerText()));
  await shot(a, '65-club-anniversaires');

  // ---------- Envoi automatique : un clic pour un client, un clic pour tous ----------
  await call(a, 'POST', '/club/customers', { firstName: 'Nadia', phone: '98111222', email: 'nadia@example.com', channels: ['email'], birthDay: dd, birthMonth: mm });
  for (let i = 0; i < 9; i++) await call(a, 'POST', '/club/customers', { firstName: `Client ${i + 1}`, phone: `5010010${i}`, channels: ['sms'] });
  await call(a, 'POST', '/club/customers', { firstName: 'Zohra', phone: '50100999', channels: ['sms'] });
  await call(a, 'POST', '/club/customers', { firstName: 'Leila', phone: '55888999', channels: ['whatsapp'] });
  await btn(a, 'Réglages').click();
  await a.waitForSelector('[aria-label="Essayer SMS"]');
  check('Rien à activer : email, SMS et WhatsApp prêts', (await a.locator('.messaging .badge.ok').count()) === 3 && (await a.locator('.messaging button', { hasText: 'Activer' }).count()) === 0);
  await a.locator('.messaging').scrollIntoViewIfNeeded();
  await shot(a, '74-envoi-des-messages');
  await a.locator('[aria-label="Essayer Email"]').click();
  await a.fill('[name=test-to]', 'patron@example.com');
  await btn(a, 'M’envoyer un essai').click();
  await a.waitForSelector('text=Message parti');
  await btn(a, 'Fermer').click();

  await tab(a, 'À faire');
  await a.locator('.todo-list li', { hasText: 'Nadia' }).locator('button').click();
  await a.waitForSelector('.toast >> text=Message envoyé à Nadia par Email.');
  await a.locator('.todo-list li', { hasText: 'Nadia' }).waitFor({ state: 'detached' });
  check('Souhaiter : un clic, message parti par email', outgoing().filter((x) => x.body.to === 'nadia@example.com').length === 1 && (await a.locator('.modal').count()) === 0);

  await btn(a, 'Écrire à mes clients').click();
  await a.locator('.modal .chip', { hasText: 'Ramadan' }).click();
  await btn(a, 'Choisir les clients').click();
  await a.waitForSelector('.audience li');
  await btn(a, 'Décocher tout').click();
  check('Décocher tout : envoi impossible', await a.locator('.modal .btn-primary').isDisabled());
  await btn(a, 'Choisir tout').click();
  await a.locator('[aria-label="Envoyer à Client 1"]').uncheck();
  await shot(a, '76-choisir-clients');
  await btn(a, 'Envoyer à 12 clients').click(); // 8 SMS, Zohra, Nadia, puis Yassine et Leila par WhatsApp
  await a.waitForSelector('.send-bar');
  await shot(a, '77-envoi-en-cours');
  await a.waitForSelector('text=Envoi terminé');
  const end = await a.locator('.modal').innerText();
  check('Offre : tous contactés d’un coup, échec et envoi à la main signalés', /^9/.test(await text(a, '.send-count')) && /Zohra/.test(end) && /2 clients à contacter vous-même/.test(end), end);
  check('Client non choisi : aucun message', !outgoing().some((x) => x.body.recipient === '21650100100') && outgoing().filter((x) => x.body.recipient && x.body.type === 'marketing').length === 8);
  await shot(a, '78-envoi-termine');
  await btn(a, 'Envoyer moi-même (2)').click();
  await btn(a, 'Ouvrir dans WhatsApp').click();
  await a.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /C’est envoyé, suivant/.test(b.innerText) && !b.disabled));
  const first = await a.jmApp.evaluate(() => globalThis.jmOpened);
  await btn(a, 'C’est envoyé, suivant').click();
  await a.waitForSelector('text=(2 sur 2)');
  await a.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /C’est envoyé/.test(b.innerText) && !b.disabled));
  const second = await a.jmApp.evaluate(() => globalThis.jmOpened);
  check('WhatsApp : le client suivant s’ouvre tout seul', first !== second && [first, second].every((u) => /^https:\/\/wa\.me\/216(22333444|55888999)\?/.test(u)), `${first} ${second}`);
  await shot(a, '75-whatsapp-suivant');
  await btn(a, 'C’est envoyé').click();
  await a.waitForSelector('.modal .badge >> text=Pas envoyé');
  await shot(a, '79-suivi-envoi');
  await btn(a, 'Fermer').click();

  await tab(a, 'Clients');
  await a.waitForSelector('.club-stats');
  await a.waitForTimeout(400);
  await shot(a, '66-club-clients');
  await a.locator('.table tr', { hasText: 'Amel' }).click();
  await a.waitForSelector('text=Membre depuis');
  await shot(a, '67-club-fiche');
  await a.keyboard.press('Escape');
  await btn(a, 'Réglages').click();
  await a.waitForSelector('.tier-row');
  await a.waitForSelector('[aria-label="Essayer Email"]');
  await shot(a, '68-club-reglages');

  for (const [w, who] of [[a, 'responsable'], [c, 'caissier']]) {
    const fit = await w.evaluate(() => { const n = document.querySelector('.nav'); return [n.scrollHeight - n.clientHeight, innerWidth, innerHeight]; });
    check(`Menu entièrement visible (${who})`, fit[0] <= 1, fit.join(' '));
  }
  await a.jmApp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setContentSize(1366, 728); });
  await a.waitForTimeout(500);
  const small = await a.evaluate(() => { const n = document.querySelector('.nav'); return [n.scrollHeight - n.clientHeight, innerWidth, innerHeight]; });
  check('Menu entièrement visible en 1366 × 768', small[0] <= 1, small.join(' '));
  await shot(a, '70-menu-petit-ecran');
  }
} catch (e) {
  check('Scénario terminé', false, e.message);
  for (const [i, x] of apps.entries()) await x.windows()[0]?.screenshot({ path: join(tmpdir(), `jm-club-${part}-${i}.png`) }).catch(() => undefined);
} finally {
  for (const x of apps) await x.close().catch(() => undefined);
  api?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
  await db.end();
  for (const d of dirs) try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }); } catch { /* fichiers encore ouverts */ }
}
console.log(`\n${ok}/${ok + ko} vérifications réussies.`);
process.exit(ko ? 1 : 0);
