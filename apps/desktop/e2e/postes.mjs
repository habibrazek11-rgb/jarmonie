// Deux postes sur le même serveur : API compilée comme chez l'hébergeur + deux applications Electron + schéma PostgreSQL jetable.
//   node apps/desktop/e2e/postes.mjs [dossier de l'API compilée]   (nécessite TEST_DATABASE_URL et `npm run build:desktop`)
import { _electron as electron } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const host = process.argv[2] ?? root;
process.loadEnvFile(join(root, 'apps/api/.env'));
const DB = process.env.TEST_DATABASE_URL.replace(/sslmode=require/, 'sslmode=verify-full');
const schema = `jm_e2e_${randomBytes(3).toString('hex')}`;
const PORT = 8794, PROXY = 8795, PASSWORD = 'Demo-2026';
let ok = 0, ko = 0;
const check = (name, good, extra = '') => { good ? ok++ : ko++; console.log(`${good ? '✔' : '✘'} ${name}${extra ? ' — ' + extra : ''}`); };

const admin = new pg.Client({ connectionString: DB });
await admin.connect();
await admin.query(`CREATE SCHEMA ${schema}`);
const env = { ...process.env, NODE_ENV: 'production', DATABASE_URL: DB, DATABASE_SCHEMA: schema, PORT: String(PORT), JWT_SECRET: randomBytes(32).toString('hex'), UPLOADTHING_TOKEN: '', LOG_LEVEL: 'info' };
const cwd = join(host, 'apps/api');
const node = (file, args = [], extra = {}) => execFileSync(process.execPath, [file, ...args], { cwd, env: { ...env, ...extra } }).toString();
let api, proxy, apiLog = '';
const apps = [], dirs = [];
try {
  node('dist/scripts/migrate.mjs');
  node('dist/scripts/seed.mjs');
  node('dist/scripts/create-user.mjs', ['--username', 'patron', '--name', 'Patron', '--role', 'admin'], { NEW_USER_PASSWORD: PASSWORD });
  await admin.query(`UPDATE ${schema}.products SET price_millimes = 5000, stock = 20`);
  api = spawn(process.execPath, ['dist/src/server.mjs'], { cwd, env });
  api.stdout.on('data', (d) => (apiLog += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/sync`)).ok) break; } catch { /* attente */ } await new Promise((r) => setTimeout(r, 300)); }

  // Mandataire : serveur endormi au début (503), puis réveillé ; compte les octets et les requêtes.
  let asleep = true, bytes = 0, seen = [];
  proxy = http.createServer((req, res) => {
    if (asleep) { res.writeHead(503); return res.end(); }
    seen.push(req.url);
    const up = http.request({ host: '127.0.0.1', port: PORT, path: req.url, method: req.method, headers: req.headers }, (r) => { r.on('data', (d) => (bytes += d.length)); res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy());
    req.pipe(up);
  }).listen(PROXY);

  const open = async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jm-poste-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ apiUrl: `http://localhost:${PROXY}` }));
    const app = await electron.launch({ args: [`--user-data-dir=${dir}`, join(root, 'apps/desktop')], env: { ...process.env, JARMONIE_USER_DATA: dir } });
    apps.push(app);
    return app.firstWindow();
  };
  const login = async (w) => {
    await w.fill('input[autocomplete=username]', 'patron');
    await w.fill('input[type=password]', PASSWORD);
    await w.keyboard.press('Enter');
  };
  const call = (w, m, p, b) => w.evaluate(([m, p, b]) => window.jarmonie.api.request(m, p, b), [m, p, b]);
  const nav = (w, t) => w.locator('.nav-item', { hasText: t }).click();
  const sees = async (w, text) => { const t = Date.now(); const good = await w.waitForFunction((x) => document.querySelector('.page')?.innerText.includes(x), text, { timeout: 15000 }).then(() => true, () => false); return [good, `${((Date.now() - t) / 1000).toFixed(1)} s`]; };

  const a = await open();
  await a.waitForSelector('text=Connexion au serveur en cours', { timeout: 15000 });
  check('Serveur endormi : message d’attente sur la page de connexion', true);
  await a.screenshot({ path: join(root, 'docs/captures/48-connexion-serveur-en-attente.png') });
  await login(a);
  await a.waitForTimeout(1500);
  check('Connexion demandée pendant l’attente : aucune erreur', (await a.locator('.notice.danger').count()) === 0);
  asleep = false;
  await a.waitForSelector('.product', { timeout: 20000 });
  check('Serveur réveillé : la connexion aboutit toute seule', true);

  const b = await open();
  await b.waitForSelector('text=Ouverture de session');
  await login(b);
  await b.waitForSelector('.product', { timeout: 20000 });
  check('Deuxième poste : connexion avec le même compte', true);

  await nav(b, 'Produits');
  await call(a, 'POST', '/products', { sku: 'PC1', name: 'Café du poste 1', price: 3000, initialStock: 9 });
  await b.fill('.page .search input', 'PC1');
  check('Produit créé sur le poste 1 : visible sur le poste 2 sans rien toucher', ...(await sees(b, 'Café du poste 1')));
  await nav(a, 'Matières premières');
  await a.fill('.page input', 'Glaces'); // liste paginée : la nouvelle catégorie est en dernière page
  await call(b, 'POST', '/categories', { name: 'Glaces du poste 2', color: 'ink' });
  check('Matière première créée sur le poste 2 : visible sur le poste 1', ...(await sees(a, 'Glaces du poste 2')));

  await nav(a, 'Historique');
  await nav(b, 'Utilisateurs');
  await call(b, 'POST', '/cash/open', { openingFloat: 0 });
  const p = (await call(b, 'GET', '/products')).data.products.find((x) => x.sku === 'PC1');
  const sale = await call(b, 'POST', '/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: p.id, quantity: 2 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 6000 });
  check('Vente du poste 2 : visible dans l’historique du poste 1', ...(await sees(a, sale.data?.sale?.number ?? sale.data?.sale?.ticketNumber ?? '6,000')));
  check('Stock du poste 1 à jour après la vente du poste 2', (await call(a, 'GET', '/products')).data.products.find((x) => x.sku === 'PC1').stock === 7);
  await call(a, 'POST', '/users', { username: 'sami', displayName: 'Sami du poste 1', role: 'caissier', password: 'secret-1' });
  await b.waitForTimeout(100);
  check('Compte créé sur le poste 1 : visible sur le poste 2', ...(await sees(b, 'Sami du poste 1')));

  // Deux ventes simultanées du même article : jamais plus que le stock.
  const one = (w, q) => call(w, 'POST', '/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: p.id, quantity: q }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 3000 * q });
  const both = await Promise.all([one(a, 5), one(b, 5)]);
  const left = (await admin.query(`SELECT stock FROM ${schema}.products WHERE sku = 'PC1'`)).rows[0].stock;
  check('Deux postes vendent 5 sur 7 en même temps : une seule vente acceptée', both.filter((r) => r.ok).length === 1 && left === 2, `reste ${left}`);

  // Bouton « Actualiser » : relit tout. Changements faits directement en base, donc invisibles pour la synchronisation.
  await admin.query(`UPDATE ${schema}.users SET display_name = 'Sami renommé' WHERE username = 'sami'`);
  await admin.query(`UPDATE ${schema}.products SET name = 'Café renommé' WHERE sku = 'PC1'`);
  await b.locator('.page-head .btn', { hasText: 'Actualiser' }).click();
  await b.locator('text=Données à jour.').waitFor();
  check('Utilisateurs : Actualiser relit les comptes', (await b.locator('.users-table').innerText()).includes('Sami renommé'));
  await b.screenshot({ path: join(root, 'docs/captures/49-utilisateurs-actualiser.png') });
  await nav(b, 'Produits');
  await b.fill('.page .search input', 'PC1');
  check('Utilisateurs : Actualiser relit aussi les produits', ...(await sees(b, 'Café renommé')));

  // Afficher le mot de passe, identifiant en majuscules, historique et profil d'un caissier.
  await nav(b, 'Utilisateurs');
  await b.locator('.page-head .btn', { hasText: 'Nouvel utilisateur' }).click();
  const form = b.locator('.modal');
  await form.locator('label.field', { hasText: 'Identifiant' }).locator('input').fill('AMINE');
  check('Nouvel utilisateur : identifiant en majuscules accepté à la saisie', (await form.locator('label.field', { hasText: 'Identifiant' }).locator('input').inputValue()) === 'AMINE');
  await form.locator('label.field', { hasText: 'Nom' }).first().locator('input').fill('Amine');
  await form.locator('.password-field input').fill('Secret-9');
  await form.locator('.password-eye').click();
  check('Nouvel utilisateur : mot de passe affiché', (await form.locator('.password-field input').getAttribute('type')) === 'text' && (await form.locator('.password-field input').inputValue()) === 'Secret-9');
  await b.screenshot({ path: join(root, 'docs/captures/50-nouvel-utilisateur-mot-de-passe.png') });
  await form.locator('.modal-foot .btn-primary').click();
  await form.waitFor({ state: 'detached' });
  await b.locator('.nav-user').click();
  await b.locator('.btn-danger', { hasText: 'Se déconnecter' }).click();
  await b.waitForSelector('text=Ouverture de session');
  await b.fill('input[autocomplete=username]', 'amine');
  const pw = b.locator('.password-field input');
  await pw.fill('Secret-9');
  await b.locator('.password-eye').click();
  check('Connexion : mot de passe affiché puis masqué, curseur conservé', (await pw.getAttribute('type')) === 'text' && await pw.evaluate((e) => e === document.activeElement));
  await b.screenshot({ path: join(root, 'docs/captures/51-connexion-mot-de-passe-affiche.png') });
  await b.locator('.password-eye').click();
  check('Connexion : mot de passe de nouveau masqué', (await pw.getAttribute('type')) === 'password');
  await b.keyboard.press('Enter');
  await b.waitForSelector('.product', { timeout: 20000 });
  check('Compte « AMINE » : connexion aussi en minuscules', true);
  const q = (await call(b, 'GET', '/products')).data.products.find((x) => x.sku !== 'PC1' && x.stock > 3 && !x.categories.some((c) => c.quantity > 0));
  const own = await call(b, 'POST', '/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: q.id, quantity: 1 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: q.price });
  await nav(b, 'Historique');
  await b.waitForSelector('.table tbody tr .cell-title, .table tbody tr td.num, .table tbody tr td');
  await b.waitForTimeout(1500);
  const lines = await b.locator('.page .table tbody tr').allInnerTexts();
  check('Historique du caissier : seulement sa vente, pas celles de l’administrateur', own.ok && lines.length === 1 && lines[0].includes('Amine'), JSON.stringify(lines));
  await b.screenshot({ path: join(root, 'docs/captures/52-historique-caissier.png') });
  await b.locator('.nav-user').click();
  await b.locator('.menu-link', { hasText: 'Mon profil' }).click();
  await b.waitForTimeout(800);
  check('Profil du caissier : aucun champ de mot de passe', (await b.locator('.modal .password-field').count()) === 0 && !/Changer le mot de passe/.test(await b.locator('.modal').innerText()));
  await b.screenshot({ path: join(root, 'docs/captures/53-profil-caissier.png') });
  await b.locator('.modal-foot .btn').click();
  await nav(a, 'Historique');
  const rows = async () => a.locator('.page .table tbody tr').count();
  const asked = Date.now();
  while ((await rows()) !== 3 && Date.now() - asked < 10000) await a.waitForTimeout(200);
  check('Historique de l’administrateur : toutes les ventes', (await rows()) === 3, `${await rows()} lignes`);
  console.log(`  (affiché en ${Date.now() - asked} ms)`);

  // Télécharger : PDF et CSV de chaque écran de l'administrateur. JM_EXPORTS=dossier pour garder les fichiers.
  const out = process.env.JM_EXPORTS ?? mkdtempSync(join(tmpdir(), 'jm-exports-'));
  if (process.env.JM_EXPORTS) mkdirSync(out, { recursive: true }); else dirs.push(out);
  const stub = (mode) => apps[0].evaluate(({ dialog }, [dir, mode]) => {
    dialog.showSaveDialog = async (_w, o) => {
      globalThis.lastDialog = o;
      return mode === 'annuler' ? { canceled: true, filePath: '' } : { canceled: false, filePath: mode === 'invalide' ? `${dir}/absent/x.pdf` : `${dir}/${o.defaultPath.split(/[\\/]/).pop()}` };
    };
  }, [out, mode]);
  await stub('ok');
  await call(a, 'POST', '/products', { sku: 'PIEGE', name: '=1+1;"piège"', barcode: '0012345678905', price: 12500, initialStock: 3 });
  await call(a, 'POST', '/hr/employees', { name: 'Sami Test', position: 'Barista', phone: '+216 20 123 456', payType: 'heure', payRate: 5000 });
  await call(a, 'POST', '/cash/movements', { kind: 'entree', amount: 2000, reason: 'Achat de lait' });
  // 450 ventes de plus : l'historique dépasse la limite de 200 lignes par lecture.
  await admin.query(`INSERT INTO ${schema}.sales (ticket_number, idempotency_key, request_hash, cashier_id, subtotal_millimes, total_millimes, payment_method)
    SELECT 'E2E-' || lpad(n::text, 4, '0'), gen_random_uuid(), 'x', (SELECT min(id) FROM ${schema}.users), 1000, 1000, 'carte' FROM generate_series(1, 450) n`);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(new Date());
  const fileOf = (name, ext) => join(out, `JarMonie-${name}-${today}.${ext}`);
  const download = async (kind) => {
    const before = await a.locator('.toast').count();
    await a.locator('.page .download > .btn').click();
    await a.locator('.download-menu button', { hasText: kind }).click();
    await a.waitForFunction(() => !document.querySelector('.download > .btn')?.disabled, null, { timeout: 30000 });
    return before;
  };
  const month = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', month: 'long', year: 'numeric' }).format(new Date()).normalize('NFD').replace(/[^a-z0-9 ]/g, '').replace(' ', '-');
  const expected = [
    ['Caisse', 'caisse', ['Achat de lait', 'Sessions de caisse', 'Attendu en caisse']],
    ['Historique', 'ventes', ['Ticket;Date;Caissier;Paiement;Articles;Total TND', 'E2E-0001', 'E2E-0450', 'Amine']],
    ['Revenus', 'revenus', ['Par jour', 'Par matière première', 'Meilleures ventes', 'Par caissier', 'Par heure']],
    ['Produits', 'produits', ['Référence;Code-barres;Produit', '"=""0012345678905"""', `"'=1+1;""piège"""`, ';12,500;']],
    ['Matières premières', 'categories', ['N°;Matière première;Produits', 'Glaces du poste 2']],
    ['Stocks', 'stocks-produits', ['Stock des produits', 'Mouvements de stock', 'Café renommé']],
    ['Personnel', `personnel-${month}`, ['Sami Test', '"=""+216 20 123 456"""', 'Heures du mois', 'Congés et absences']],
    ['Utilisateurs', 'utilisateurs', ['AMINE', 'Administrateur', 'Sessions ouvertes']],
  ];
  for (const [screen, name, words] of expected) {
    await nav(a, screen);
    await a.waitForSelector('.page .download > .btn:not([disabled])', { timeout: 15000 });
    await a.waitForTimeout(1200);
    await download('CSV');
    await download('PDF');
    const csv = existsSync(fileOf(name, 'csv')) ? readFileSync(fileOf(name, 'csv'), 'utf8') : '';
    const pdf = existsSync(fileOf(name, 'pdf')) ? readFileSync(fileOf(name, 'pdf')) : Buffer.alloc(0);
    const missing = words.filter((w) => !csv.includes(w));
    check(`Télécharger ${screen} : CSV complet et PDF valide`, csv.startsWith('﻿') && !missing.length && !/undefined|NaN|\[object/.test(csv) && pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 5000, missing.length ? `manque : ${missing.join(' | ')}` : `${csv.split('\r\n').length - 1} lignes, PDF ${Math.round(pdf.length / 1024)} Ko`);
    if (screen === 'Historique') check('Historique téléchargé : toutes les ventes, pas seulement une page', csv.trim().split('\r\n').length === 454);
    if (screen === 'Utilisateurs') check('Utilisateurs téléchargés : aucun mot de passe', !/argon|\$2|scrypt|mot de passe|password/i.test(csv));
    await a.waitForTimeout(300);
    await apps[0].evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1180, 720); });
    await a.waitForTimeout(400);
    const fits = await a.evaluate(() => { const r = document.querySelector('.download').getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0 && document.documentElement.scrollWidth <= innerWidth; });
    check(`${screen} : bouton entier dans la plus petite fenêtre`, fits);
    await a.screenshot({ path: join(out, `ecran-${name}.png`) });
    await apps[0].evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
  }
  await nav(a, 'Produits');
  await a.fill('.page .search input', 'PC1');
  await a.waitForTimeout(800);
  await download('CSV');
  check('Produits filtrés : seul le résultat de la recherche est téléchargé', readFileSync(fileOf('produits', 'csv'), 'utf8').trim().split('\r\n').length === 2);
  await a.locator('.page .download > .btn').click();
  await a.screenshot({ path: join(root, 'docs/captures/54-telecharger-pdf-csv.png') });
  await a.keyboard.press('Escape');
  check('Menu Télécharger : fermé par Échap', (await a.locator('.download-menu').count()) === 0);
  await a.waitForTimeout(6000);
  await stub('annuler');
  await download('PDF');
  check('Enregistrement annulé : aucun message d’erreur', (await a.locator('.toast').count()) === 0);
  await stub('invalide');
  await download('PDF');
  check('Dossier impossible : message clair', /n’a pas pu être créé/.test(await a.locator('.toasts').innerText()));
  await nav(a, 'Vente');
  await a.waitForSelector('.product');
  check('Vente : pas de bouton Télécharger', (await a.locator('.download').count()) === 0);
  const seenByCashier = [];
  for (const x of await b.locator('.nav-item').allInnerTexts()) { await nav(b, x.trim().split('\n')[0]); await b.waitForTimeout(700); if (await b.locator('.download').count()) seenByCashier.push(x); }
  check('Caissier : aucun bouton Télécharger', seenByCashier.length === 0, seenByCashier.join(', '));

  // Au repos : la base n'est pas sollicitée, presque rien n'est transféré.
  await a.waitForTimeout(6000);
  seen = []; bytes = 0;
  await a.waitForTimeout(30000);
  check('Au repos, deux postes : seul /sync est demandé (base en veille possible)', seen.length > 5 && seen.every((u) => u === '/sync'), `${seen.length} requêtes, ${bytes} octets en 30 s`);
  bytes = 0;
  await call(a, 'GET', '/products?includeInactive=true');
  console.log(`  catalogue compressé : ${bytes} octets`);
} finally {
  for (const x of apps) await x.close().catch(() => undefined);
  proxy?.close();
  api?.kill();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
  await admin.end();
  for (const d of dirs) try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }); } catch { /* fichiers encore ouverts */ }
}
console.log(`\n${ok}/${ok + ko} vérifications réussies.`);
process.exit(ko ? 1 : 0);
