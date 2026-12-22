// Test de bout en bout : application Electron compilée + API locale + PostgreSQL (schéma Neon jetable).
// Parcours : connexion → scan → panier → encaissement espèces → stock → ticket → historique,
// puis encaissement carte avec réponse réseau perdue et reprise automatique.
//   node apps/desktop/e2e/e2e.mjs   (nécessite apps/api/.env avec TEST_DATABASE_URL, et `npm run build:desktop`)
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const apiDir = join(root, 'apps/api');
const shots = join(root, 'docs/captures');
mkdirSync(shots, { recursive: true });
process.loadEnvFile(join(apiDir, '.env'));
const DB = process.env.TEST_DATABASE_URL.replace(/sslmode=require/, 'sslmode=verify-full');
const schema = `jm_e2e_${randomBytes(3).toString('hex')}`;
const API_PORT = 8790;
const PROXY_PORT = 8791;
const PASSWORD = 'Demo-2026';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✔' : '✘'} ${name}${extra ? ' — ' + extra : ''}`);
};

function run(cmd, args, env) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { cwd: apiDir, env: { ...process.env, ...env }, stdio: 'pipe', shell: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (c) => (c === 0 ? res(out) : rej(new Error(out))));
  });
}

const admin = new pg.Client({ connectionString: DB });
await admin.connect();
await admin.query(`CREATE SCHEMA ${schema}`);
const env = { DATABASE_URL: DB, DATABASE_SCHEMA: schema };
let api;
let proxy;
let app;
let userData;
try {
  await run('npx', ['tsx', 'scripts/migrate.ts'], env);
  await run('npx', ['tsx', 'scripts/seed.ts'], env);
  await run('npx', ['tsx', 'scripts/create-user.ts', '--username', 'admin', '--name', '"Amel Ben Salah"', '--role', 'admin'], { ...env, NEW_USER_PASSWORD: PASSWORD });
  await run('npx', ['tsx', 'scripts/create-user.ts', '--username', 'caisse1', '--name', '"Sami Trabelsi"', '--role', 'caissier'], { ...env, NEW_USER_PASSWORD: PASSWORD });
  // Prix et stocks de démonstration (fictifs) uniquement dans ce schéma jetable.
  await admin.query(`SET search_path TO ${schema}`);
  await admin.query(`UPDATE products SET price_millimes = 4500 + (id * 1250) % 23000, stock = 6 + (id * 7) % 30`);
  await admin.query(`UPDATE products SET stock = 1 WHERE barcode = '84001024'`);
  await admin.query(`UPDATE products SET stock = 3, low_stock_threshold = 5 WHERE barcode = '84001001'`);
  await admin.query(`UPDATE products SET stock = 0 WHERE barcode = '84001055'`);
  await admin.query(`UPDATE products SET price_millimes = 0 WHERE barcode IN ('84001033', '84001034')`);
  // Code-barres à zéros initiaux (EAN-13 fictif) pour vérifier qu'ils sont conservés jusqu'au scan.
  await admin.query(`UPDATE products SET barcode = '0012345678905', stock = 20 WHERE barcode = '84001040'`);
  await admin.query(`UPDATE settings SET value = value || '{"addressLines":["Avenue Habib Bourguiba","Tunis"],"phone":"+216 70 000 000"}'::jsonb WHERE key = 'shop'`);

  api = spawn('npx', ['tsx', 'src/server.ts'], {
    cwd: apiDir, shell: true, stdio: 'pipe',
    // PHOTO_STORAGE=memory : stockage photo simulé (UploadThing n'est jamais appelé par les tests ; refusé en production).
    env: { ...process.env, ...env, PORT: String(API_PORT), HOST: '127.0.0.1', JWT_SECRET: randomBytes(32).toString('hex'), LOG_LEVEL: 'warn', PHOTO_STORAGE: 'memory', UPLOADTHING_TOKEN: '' },
  });
  api.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${API_PORT}/health`)).ok) break; } catch { /* attente */ }
    await new Promise((r) => setTimeout(r, 500));
  }

  // Mandataire : peut laisser passer une vente puis couper la connexion avant que la réponse n'arrive au poste.
  let dropNextSale = false;
  let saleRequestsSeen = 0;
  proxy = http.createServer((req, res) => {
    const up = http.request({ host: '127.0.0.1', port: API_PORT, path: req.url, method: req.method, headers: req.headers }, (ur) => {
      if (req.method === 'POST' && req.url === '/sales') saleRequestsSeen++;
      if (dropNextSale && req.method === 'POST' && req.url === '/sales') {
        dropNextSale = false;
        ur.resume();
        ur.on('end', () => req.socket.destroy()); // la vente est validée côté serveur, mais la réponse est perdue
        return;
      }
      res.writeHead(ur.statusCode, ur.headers);
      ur.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  }).listen(PROXY_PORT);

  userData = mkdtempSync(join(tmpdir(), 'jm-e2e-'));
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ apiUrl: `http://localhost:${PROXY_PORT}`, printerName: '', silentPrint: false, printLogo: true }));
  app = await electron.launch({ args: [`--user-data-dir=${userData}`, join(root, 'apps/desktop')], env: { ...process.env, JARMONIE_USER_DATA: userData } });
  const win = await app.firstWindow();
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.unmaximize(); b.setContentSize(w, h); b.center(); }, [w, h]);
  await win.waitForSelector('text=Ouverture de session');
  await size(1366, 768);
  await win.waitForTimeout(400);
  check('Connexion : ni adresse du serveur ni version affichées', !/localhost|http|Modifier|v\d/.test(await win.locator('.login').innerText()));
  await win.screenshot({ path: join(shots, '01-connexion-1366.png') });

  // Connexion caissier
  await win.fill('input[autocomplete=username]', 'caisse1');
  await win.fill('input[type=password]', PASSWORD);
  const signIn = Date.now();
  await win.keyboard.press('Enter');
  await win.waitForSelector('text=Vente en cours');
  await win.waitForSelector('.product');
  check('Connexion en ligne : premier écran complet en moins de 2 s', Date.now() - signIn < 2000, `${Date.now() - signIn} ms`);
  await win.waitForSelector('.pager');
  const pagerText = await win.locator('.pager-info').innerText();
  const xs = new Set(await win.locator('.product').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left))));
  check('Connexion caissier et chargement du catalogue (56 produits paginés)', pagerText.includes('sur 56'), pagerText);
  check('Grille de vente : 4 produits par ligne', xs.size === 4, `${await win.locator('.product').count()} produits sur la page`);
  const firstOnPage1 = await win.locator('.product .product-name').first().innerText();
  await win.locator('.pager-btn[aria-label="Page suivante"]').click();
  await win.waitForTimeout(150);
  const firstOnPage2 = await win.locator('.product .product-name').first().innerText();
  check('Pagination : page suivante affiche d’autres produits', firstOnPage1 !== firstOnPage2 && (await win.locator('.pager-btn[aria-current=page]').innerText()) === '2', `${firstOnPage1} → ${firstOnPage2}`);
  await win.locator('.pager-btn[aria-label="Page 1"]').click();
  const navLabels = await win.locator('.nav-item').allInnerTexts();
  check('Navigation filtrée par permissions (ni « Produits », « Revenus » ni « Utilisateurs » pour un caissier)',
    !navLabels.some((t) => t.includes('Produits') || t.includes('Revenus') || t.includes('Matières premières') || t.includes('Utilisateurs') || t.includes('Paramètres')), navLabels.map((t) => t.trim()).join(', '));
  const nav = (label) => win.locator('.nav-item', { hasText: label }).click();

  // Caisse fermée : encaissement bloqué jusqu'à l'ouverture avec un fond de caisse.
  await win.waitForSelector('text=La caisse est fermée');
  check('Caisse fermée : encaissement bloqué', await win.locator('.btn-checkout').isDisabled());
  await win.locator('.till-closed .btn').click();
  await win.waitForSelector('h1:has-text("Caisse")');
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '02a-caisse-fermee-1366.png') });
  await win.locator('.quick-cash .btn', { hasText: '100,000' }).click();
  await win.locator('button', { hasText: 'Ouvrir la caisse' }).click();
  await win.waitForSelector('text=Espèces attendues dans le tiroir');
  const { rows: [opened] } = await admin.query(`SELECT opening_float_millimes AS f FROM cash_sessions WHERE closed_at IS NULL`);
  check('Ouverture de caisse : fond de 100 TND enregistré', Number(opened?.f) === 100_000);
  await nav('Vente');
  await win.waitForSelector('.till-pill');

  // Scan d'un code-barres (lecteur en émulation clavier : frappe rapide + Entrée)
  await win.locator('.cart-head h2').click();
  await win.keyboard.press('F3');
  await win.keyboard.type('84001021', { delay: 8 });
  await win.keyboard.press('Enter');
  await win.waitForSelector('.cart-line');
  check('Scan 84001021 → Harissa L’Originelle ajoutée au panier', (await win.locator('.cart-line .name').first().innerText()).includes("Harissa L'Originelle"));
  await win.keyboard.type('84001021', { delay: 8 });
  await win.keyboard.press('Enter');
  await win.waitForTimeout(150);
  check('Deuxième scan → quantité 2', (await win.locator('.cart-line .qty input').first().inputValue()) === '2');

  // Recherche + filtre catégorie + ajout tactile
  await win.fill('.catalog .search input', 'granola');
  await win.locator('.product', { hasText: '300 g' }).click();
  await win.fill('.catalog .search input', '');
  await win.locator('.chip', { hasText: 'Confitures' }).click();
  await win.waitForTimeout(150);
  check('Filtre matière première « Confitures »', (await win.locator('.product').count()) === 6);
  await win.locator('.chip', { hasText: 'Tous' }).click();

  // Stock insuffisant (stock = 1)
  await win.keyboard.press('F3');
  await win.keyboard.type('84001024', { delay: 8 });
  await win.keyboard.press('Enter');
  await win.keyboard.type('84001024', { delay: 8 });
  await win.keyboard.press('Enter');
  await win.waitForSelector('.toast.error');
  check('Message « Stock insuffisant » au-delà du stock disponible', (await win.locator('.toast.error').first().innerText()).includes('Stock insuffisant'));
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '02-caisse-panier-1366.png') });

  const totalText = await win.locator('.total-row .value').innerText();
  // Encaissement espèces
  await win.keyboard.press('F12');
  await win.waitForSelector('.pay-total');
  await win.keyboard.type('100');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '03-encaissement-especes-1366.png') });
  const changeText = await win.locator('.change .value').innerText();
  await win.keyboard.press('Enter');
  await win.waitForSelector('text=Paiement confirmé par le serveur');
  const ticket1 = (await win.locator('.modal-head h2').innerText()).match(/JM-\d{6}/)?.[0];
  check('Encaissement espèces confirmé par l’API', !!ticket1, `${ticket1} · total ${totalText.replace(/\s+/g, ' ')} · monnaie ${changeText}`);
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '04-ticket-1366.png') });

  const { rows: [h] } = await admin.query(`SELECT stock FROM products WHERE barcode = '84001021'`);
  const { rows: [g] } = await admin.query(`SELECT count(*)::int n FROM stock_movements m JOIN sales s ON s.id = m.sale_id WHERE s.ticket_number = $1`, [ticket1]);
  const { rows: [orig] } = await admin.query(`SELECT 6 + (id * 7) % 30 AS initial FROM products WHERE barcode = '84001021'`);
  check('Stock décrémenté en base (Harissa −2)', h.stock === orig.initial - 2, `${orig.initial} → ${h.stock}`);
  check('Mouvements de stock liés au ticket', g.n === 3, `${g.n} mouvements`);

  await win.keyboard.press('n');
  await win.waitForSelector('text=Panier vide');
  check('Nouvelle vente : panier réinitialisé', true);

  // Perte de la réponse réseau après validation serveur
  await win.fill('.catalog .search input', 'granola');
  await win.locator('.product', { hasText: 'Granola' }).first().click();
  await win.fill('.catalog .search input', '');
  await win.keyboard.press('F12');
  await win.waitForSelector('.pay-total');
  await win.keyboard.press('F2');
  await win.fill('.modal input.input:not([type])', 'AUTH-778812');
  await win.locator('.modal input[type=checkbox]').check();
  const before = (await admin.query('SELECT count(*)::int n FROM sales')).rows[0].n;
  dropNextSale = true;
  const seenBefore = saleRequestsSeen;
  await win.locator('.modal-foot .btn-primary').click();
  const sawPending = await win.waitForSelector('text=Confirmation en attente', { timeout: 20_000 }).then(() => true).catch(() => false);
  if (sawPending) await win.screenshot({ path: join(shots, '05-confirmation-en-attente-1366.png') });
  await win.waitForSelector('text=Vente retrouvée et confirmée par le serveur', { timeout: 30_000 });
  const after = (await admin.query('SELECT count(*)::int n FROM sales')).rows[0].n;
  check('Réponse perdue → « Confirmation en attente » affichée', sawPending);
  check('Reprise : vente retrouvée par sa clé d’idempotence, sans doublon', after === before + 1 && saleRequestsSeen === seenBefore + 1, `${before} → ${after} vente(s)`);
  const pendingLeft = await win.evaluate(() => localStorage.getItem('jm.pendingCheckout'));
  check('Encaissement en attente effacé après confirmation', pendingLeft === null);
  await win.screenshot({ path: join(shots, '06-vente-retrouvee-1366.png') });
  await win.keyboard.press('n');

  // Historique et réimpression
  await win.keyboard.press('Alt+3');
  await win.waitForSelector('text=Historique des ventes');
  await win.waitForSelector('.table tbody tr.clickable');
  check('Historique : 2 ventes du jour', (await win.locator('.table tbody tr.clickable').count()) === 2);
  await win.locator('.table tbody tr.clickable').last().click();
  await win.waitForSelector('text=DUPLICATA');
  check('Historique : ticket rechargé avec mention DUPLICATA pour la réimpression', true);
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '07-historique-1366.png') });

  // Déconnexion (menu de session) puis administrateur en 1920 × 1080
  await win.locator('.nav-user').click();
  await win.waitForSelector('.user-menu');
  check('Menu de session : connexion et échéance affichées', (await win.locator('.user-menu').innerText()).includes('Session valable'));
  await win.locator('.user-menu .btn', { hasText: 'Se déconnecter' }).click();
  await win.waitForSelector('text=Ouverture de session');
  let ended;
  for (let i = 0; i < 30 && ended?.end_reason !== 'deconnexion'; i++) {
    await win.waitForTimeout(100);
    ({ rows: [ended] } = await admin.query(
      `SELECT s.end_reason, s.station FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE u.username = 'caisse1' ORDER BY s.created_at DESC LIMIT 1`));
  }
  check('Déconnexion : session fermée côté serveur', ended?.end_reason === 'deconnexion', `poste ${ended?.station}`);
  await win.fill('input[autocomplete=username]', 'admin');
  await win.fill('input[type=password]', PASSWORD);
  await win.keyboard.press('Enter');
  await win.waitForSelector('text=Vente en cours');
  await size(1920, 1080);
  await win.waitForTimeout(400);
  const pick = async (search, text, times = 1) => {
    await win.fill('.catalog .search input', search);
    for (let i = 0; i < times; i++) await win.locator('.product', { hasText: text }).first().click();
    await win.fill('.catalog .search input', '');
  };
  await pick('bsissa aux fruits', 'Bsissa aux fruits secs');
  await pick('eau florale de rose', 'Eau florale de rose', 2);
  await pick('magnum', 'Magnum');

  // Administrateur : un produit sans prix ouvre la saisie rapide (prix + réapprovisionnement)
  const { rows: [dm0] } = await admin.query(`SELECT stock FROM products WHERE barcode = '84001033'`);
  await win.fill('.catalog .search input', 'douceur de maman');
  await win.locator('.product', { hasText: 'Douceur de Maman' }).click();
  await win.waitForSelector('text=Prix non défini');
  await win.keyboard.type('9,5');
  await win.fill('.modal input[aria-label="Quantité à ajouter au stock"]', '12');
  await win.waitForTimeout(150);
  await win.screenshot({ path: join(shots, '08a-saisie-rapide-prix-1920.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.cart-line:has-text("Douceur de Maman")');
  await win.fill('.catalog .search input', '');
  const { rows: [dm] } = await admin.query(`SELECT price_millimes p, stock, (SELECT count(*)::int FROM stock_movements m WHERE m.product_id = products.id AND reason = 'reapprovisionnement') mv FROM products WHERE barcode = '84001033'`);
  check('Saisie rapide : prix 9,500 et stock +12 tracés, produit ajouté au panier', Number(dm.p) === 9500 && dm.stock === dm0.stock + 12 && dm.mv === 1, `prix ${dm.p} · stock ${dm0.stock} → ${dm.stock}`);
  await win.keyboard.press('F9');
  await win.keyboard.type('15');
  await win.keyboard.press('Enter');
  await win.waitForTimeout(200);
  check('Administrateur : remise de 15 % au-delà du plafond caissier', (await win.locator('.sum-row.discount').innerText()).includes('15'));
  await win.screenshot({ path: join(shots, '08-caisse-admin-1920.png') });
  await nav('Produits');
  await win.waitForSelector('h1:has-text("Produits")');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '09-produits-1920.png') });

  // Fiche produit : scan dans le champ « Code-barres » (Entrée ne doit pas enregistrer) et photo du produit
  const photo = (fmt) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${fmt === 'png' ? '#6b7a2e' : '#ae8c47'}"/><stop offset="1" stop-color="#3c461a"/></linearGradient></defs>
      <rect width="640" height="420" fill="url(#g)"/><circle cx="320" cy="215" r="120" fill="#faf8f2" opacity=".92"/>
      <rect x="262" y="120" width="116" height="34" rx="10" fill="#ae8c47"/><text x="320" y="240" font-size="44" text-anchor="middle" fill="#3c461a" font-family="Georgia">${fmt.toUpperCase()}</text></svg>`))[fmt]().toBuffer();
  const { rows: [target] } = await admin.query(`SELECT id, name FROM products WHERE barcode = '84001045'`);
  const openProduct = async (search) => {
    await win.fill('input[placeholder="Nom, référence ou code-barres"]', search);
    await win.locator('.admin-card-actions .btn', { hasText: 'Modifier' }).first().click();
    await win.waitForSelector('.modal-head h2:has-text("Modifier le produit")');
  };
  await openProduct('84001045');
  await win.locator('.scan-btn').click();
  await win.keyboard.type('0084001099', { delay: 6 });
  await win.keyboard.press('Enter');
  await win.waitForTimeout(250);
  check('Fiche produit : scan dans le champ Code-barres, Entrée n’enregistre pas la fiche (zéros conservés)',
    (await win.locator('.modal-head h2:has-text("Modifier le produit")').count()) === 1
    && (await win.inputValue('#product-barcode')) === '0084001099' && (await win.locator('.scan-field .field-ok').count()) === 1);
  await win.fill('#product-barcode', '84001021');
  check('Fiche produit : code-barres déjà attribué signalé', (await win.locator('.scan-field .field-error').innerText()).includes('Déjà utilisé par'));
  await win.fill('#product-barcode', '0084001099');
  const fileInput = win.locator('.photo-field input[type=file]');
  await fileInput.setInputFiles({ name: 'faux.png', mimeType: 'image/png', buffer: Buffer.from('ceci n’est pas une image') });
  await win.waitForSelector('.photo-field .notice.danger');
  check('Photo : contenu non image refusé par le serveur, message clair', (await win.locator('.photo-field .notice.danger').innerText()).includes('JPEG, PNG ou WebP'));
  await fileInput.setInputFiles({ name: 'lourde.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(6 * 1024 * 1024, 1) });
  await win.waitForTimeout(150);
  check('Photo : plus de 5 Mo refusée avant envoi', (await win.locator('.photo-field .notice.danger').innerText()).includes('5 Mo maximum'));
  await fileInput.setInputFiles({ name: 'zrir.png', mimeType: 'image/png', buffer: await photo('png') });
  await win.waitForSelector('text=Nouvelle photo prête');
  await win.screenshot({ path: join(shots, '19-fiche-produit-photo-1920.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const { rows: [ph1] } = await admin.query(`SELECT barcode, image_key, left(image_url, 15) AS u FROM products WHERE id = $1`, [target.id]);
  check('Photo ajoutée : URL et clé enregistrées en base avec le code-barres scanné',
    ph1.barcode === '0084001099' && !!ph1.image_key && ph1.u === 'data:image/png;', `${ph1.barcode} · ${ph1.image_key}`);
  await openProduct('0084001099');
  check('Photo affichée dans la fiche', (await win.locator('.photo-frame img[alt="Aperçu de la photo"]').count()) === 1);
  await fileInput.setInputFiles({ name: 'zrir-2.jpg', mimeType: 'image/jpeg', buffer: await photo('jpeg') });
  await win.waitForSelector('text=Nouvelle photo prête');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForTimeout(600);
  const { rows: [ph2] } = await admin.query(`SELECT image_key, left(image_url, 16) AS u, (SELECT count(*)::int FROM photo_deletions) AS q FROM products WHERE id = $1`, [target.id]);
  check('Photo remplacée : nouvelle photo enregistrée, ancienne supprimée du stockage ensuite',
    ph2.image_key !== ph1.image_key && ph2.u === 'data:image/jpeg;' && ph2.q === 0);
  await win.fill('input[placeholder="Nom, référence ou code-barres"]', '');
  await win.waitForTimeout(150);
  await win.screenshot({ path: join(shots, '20-produits-photo-1920.png') });

  // Profil, puis suppression : définitive si jamais vendu, sinon retrait de la vente
  const search = 'input[placeholder="Nom, référence ou code-barres"]';
  await win.fill(search, '84001021');
  await win.locator('.admin-card-main').first().click();
  await win.waitForSelector('.profile-list');
  check('Produits : profil avec les ventes du produit', /Quantité vendue\s*2/.test(await win.locator('.modal-body').innerText()));
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '20b-produit-profil-1920.png') });
  await win.locator('.modal-foot .btn-danger').click();
  await win.waitForSelector('text=Déjà vendu');
  check('Produits : produit déjà vendu non supprimable, retrait de la vente proposé',
    (await win.locator('.modal-foot .btn', { hasText: 'Retirer de la vente' }).count()) === 1 && (await win.locator('.modal-foot .btn-danger').count()) === 0);
  await win.keyboard.press('Escape');
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.locator('.page-head .btn-primary').click();
  const field = (label) => win.locator('.modal .field', { hasText: label }).locator('input').first();
  await field('Nom *').fill('Produit à supprimer');
  await field('Référence *').fill('JM-TMP');
  await field('Prix de vente').fill('5');
  await field('Quantité en stock').fill('3');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.fill(search, 'JM-TMP');
  await win.locator('.admin-card-actions .btn-danger').click();
  await win.locator('.modal-foot .btn-danger:not([disabled])').waitFor();
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '20c-produit-suppression-1920.png') });
  await win.locator('.modal-foot .btn-danger').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  check('Produits : produit jamais vendu supprimé (base et écran)',
    (await admin.query(`SELECT 1 FROM products WHERE sku = 'JM-TMP'`)).rowCount === 0 && (await win.locator('.admin-card').count()) === 0);
  await win.fill(search, '');
  await nav('Stocks');
  await win.waitForSelector('h1:has-text("Stocks")');
  await win.waitForSelector('.panel-side .badge');
  check('Stocks : derniers mouvements affichés', (await win.locator('.panel-side .badge').count()) >= 4);
  await win.screenshot({ path: join(shots, '10-stocks-1920.png') });
  check('Stocks : tableau paginé (10 lignes par page)',
    (await win.locator('.pager-info').innerText()).includes('sur 56') && (await win.locator('.page-body .table tbody tr').count()) === 10);
  // Actualiser : un changement fait sur un autre poste (quantité et mouvement) apparaît, avec confirmation
  await admin.query(`UPDATE products SET stock = stock + 7 WHERE barcode = '84001002'`);
  await admin.query(`INSERT INTO stock_movements (product_id, delta, stock_after, reason, note) SELECT id, 7, stock, 'reapprovisionnement', 'Autre poste' FROM products WHERE barcode = '84001002'`);
  const { rows: [remote] } = await admin.query(`SELECT stock FROM products WHERE barcode = '84001002'`);
  await win.locator('.page-head .btn', { hasText: 'Actualiser' }).click();
  await win.waitForSelector('text=Stocks à jour.');
  check('Stocks : Actualiser recharge quantités et mouvements, avec confirmation',
    (await win.locator('.table tbody tr', { hasText: 'JM-002' }).locator('td').nth(1).innerText()) === String(remote.stock)
    && (await win.locator('.panel-side').innerText()).includes('Autre poste'));
  await win.fill('.page-body .search input', '0084001099');
  await win.locator('.page-body .table tbody tr').first().click();
  await win.waitForSelector('.profile');
  check('Stocks : photo dans la liste et dans le profil du produit',
    (await win.locator('.table tbody .thumb .photo').count()) === 1 && (await win.locator('.profile-hero .photo').count()) === 1);
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '10b-stocks-profil-1920.png') });
  await win.locator('.profile-btn.zoom').click();
  await win.waitForSelector('.modal .photo-view');
  check('Stocks : photo entière affichée en grand', await win.locator('.photo-view').evaluate((e) => e.complete && e.naturalWidth > 0 && getComputedStyle(e).objectFit === 'contain'));
  await win.locator('.modal-foot .btn').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.locator('.profile-btn.close').click();
  const badge = await win.locator('.nav-item .nav-badge').innerText().catch(() => '');
  check('Vente en cours signalée sur l’onglet Vente pendant la navigation', badge === '5', `badge « ${badge} »`);
  await nav('Vente');
  await win.waitForSelector('.cart-line');
  check('Panier conservé après Produits → Stocks → Vente (lignes, quantités et remise)',
    (await win.locator('.cart-line').count()) === 4 && (await win.locator('.sum-row.discount').innerText()).includes('15'),
    `${await win.locator('.cart-line').count()} lignes`);

  // Lecteur de codes-barres (émulation clavier simulée par Playwright : rafale de touches + suffixe)
  const { rows: [zp] } = await admin.query(`SELECT name FROM products WHERE barcode = '0012345678905'`);
  const scan = async (code, suffix = 'Enter') => {
    await win.keyboard.type(code, { delay: 6 });
    if (suffix) await win.keyboard.press(suffix);
    await win.waitForTimeout(suffix ? 250 : 450);
  };
  const zQty = async () => win.locator('.cart-line', { hasText: zp.name }).locator('.qty input').inputValue().catch(() => '0');
  const linesBefore = await win.locator('.cart-line').count();
  await scan('0012345678905');
  check('Scan d’un code à zéros initiaux (0012345678905) → produit ajouté', (await win.locator('.cart-line').count()) === linesBefore + 1 && (await zQty()) === '1', zp.name);
  await scan('0012345678905');
  check('Deux scans consécutifs du même produit → quantité 2', (await zQty()) === '2');
  await scan('12345678905');
  await win.waitForSelector('.toast:has-text("Code-barres inconnu : 12345678905")');
  check('Code inconnu (zéros retirés) : « Code-barres inconnu », panier intact', (await win.locator('.cart-line').count()) === linesBefore + 1 && (await zQty()) === '2');
  await scan('0012345678905', 'Tab');
  check('Lecteur avec suffixe Tab → quantité 3', (await zQty()) === '3');
  await scan('0012345678905', null);
  check('Lecteur sans suffixe (fin détectée au silence) → quantité 4', (await zQty()) === '4');
  // Lecteur réglé en QWERTY sur un Windows AZERTY : 84001021 arrive en « _'àà&àé& ».
  await win.evaluate(async (chars) => {
    for (const key of chars) { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); await new Promise((r) => setTimeout(r, 5)); }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }, [..."_'àà&àé&"]);
  await win.waitForTimeout(250);
  check("Disposition clavier inversée corrigée (_'àà&àé& → 84001021)", (await win.locator('.cart-line', { hasText: "Harissa L'Originelle" }).count()) === 1);
  // Le focus revient au scan après une modification de quantité
  await win.locator('.cart-line', { hasText: zp.name }).locator('.qty input').click();
  const paused = await win.locator('.scan-state').innerText();
  await win.keyboard.press('Enter');
  await win.waitForTimeout(100);
  check('Indicateur de scan : en pause dans un champ de quantité, prêt après Entrée',
    paused.includes('Scan en pause') && (await win.locator('.scan-state').innerText()).includes('Scan prêt'));
  // Saisie manuelle (F4)
  await win.keyboard.press('F4');
  await win.waitForSelector('.modal-head h2:has-text("Saisir un code-barres")');
  await win.keyboard.type('99999999');
  await win.keyboard.press('Enter');
  await win.waitForSelector('.modal .notice.danger:has-text("Code-barres inconnu : 99999999")');
  await win.fill('.modal input[aria-label="Code-barres"]', '0084001099');
  await win.keyboard.press('Enter');
  await win.waitForSelector('.modal', { state: 'detached' });
  check('Saisie manuelle : code inconnu signalé, puis code valide ajouté au panier', (await win.locator('.cart-line', { hasText: target.name }).count()) === 1);
  await win.fill('.catalog .search input', '0084001099');
  await win.waitForTimeout(150);
  const src = await win.locator('.product .product-media img').first().getAttribute('src');
  check('Photo affichée dans la grille de caisse', src?.startsWith('data:image/jpeg') === true);
  await win.screenshot({ path: join(shots, '21-caisse-photo-scan-1920.png') });
  await win.fill('.catalog .search input', '');

  // Catégories : création avec une teinte de la charte
  await nav('Matières premières');
  await win.waitForSelector('article.cat-card');
  check('Matières premières : 10 matières premières paginées (8 par page, 4 par ligne)',
    (await win.locator('article.cat-card').count()) === 8 && (await win.locator('.pager-info').innerText()).includes('sur 10')
    && new Set(await win.locator('article.cat-card').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)))).size === 4);
  await win.screenshot({ path: join(shots, '13a-categories-page-1-1920.png') });
  await win.locator('button', { hasText: 'Nouvelle matière première' }).click();
  await win.fill('.modal input.input', 'Coffrets cadeaux');
  await win.locator('.swatch', { hasText: 'Doré' }).click();
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '12-categorie-nouvelle-1920.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.cat-card[aria-label="Coffrets cadeaux"]');
  const { rows: [newCat] } = await admin.query(`SELECT color FROM categories WHERE name = 'Coffrets cadeaux'`);
  check('Matières premières : création enregistrée en base (teinte dorée)', newCat?.color === 'gold');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '13-categories-1920.png') });

  // Caisse : sortie d'espèces puis clôture avec comptage et rapport Z
  await nav('Caisse');
  await win.waitForSelector('text=Espèces attendues dans le tiroir');
  await win.locator('.page-head .btn', { hasText: 'Sortie d’espèces' }).click();
  await win.keyboard.type('20');
  await win.locator('.quick-reasons .chip', { hasText: 'Dépôt en banque' }).click();
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.timeline li');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '14-caisse-ouverte-1920.png') });
  const { rows: [exp] } = await admin.query(
    `SELECT cs.id, cs.opening_float_millimes + coalesce((SELECT sum(total_millimes) FROM sales WHERE cash_session_id = cs.id AND payment_method='especes'),0) - 20000 AS expected
     FROM cash_sessions cs WHERE closed_at IS NULL`);
  await win.locator('.page-head .btn', { hasText: 'Clôturer la caisse' }).click();
  await win.locator('.modal .seg button', { hasText: 'Montant total' }).click();
  await win.fill('.modal .cash-input', String((Number(exp.expected) - 500) / 1000).replace('.', ','));
  await win.waitForSelector('.recon .short');
  await win.waitForTimeout(150);
  await win.screenshot({ path: join(shots, '15-cloture-comptage-1920.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal-head h2:has-text("Rapport Z —")');
  const { rows: [z] } = await admin.query(`SELECT expected_cash_millimes AS e, counted_cash_millimes AS c FROM cash_sessions WHERE id = $1`, [exp.id]);
  check('Clôture : attendu figé par le serveur, écart de −0,500 au rapport Z',
    Number(z.e) === Number(exp.expected) && Number(z.c) === Number(exp.expected) - 500 && (await win.locator('.modal').innerText()).includes('RAPPORT Z'),
    `attendu ${Number(z.e) / 1000} · compté ${Number(z.c) / 1000}`);
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '16-rapport-z-1920.png') });
  await win.keyboard.press('Escape');
  await win.waitForSelector('text=La caisse est fermée');
  check('Après clôture : l’écran propose de rouvrir la caisse', true);

  // Revenus
  await nav('Revenus');
  await win.waitForSelector('.stat.hero');
  await win.waitForSelector('.chart svg');
  const revText = await win.locator('.stats').innerText();
  check('Revenus : 2 ventes et chiffre d’affaires du jour', /Ventes\s*2/i.test(revText.replace(/\n/g, ' ')), revText.split('\n').slice(0, 3).join(' '));
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '17-revenus-1920.png') });

  // Utilisateurs : CRUD administrateur
  await nav('Utilisateurs');
  await win.waitForSelector('h1:has-text("Utilisateurs")');
  await win.waitForSelector('.users-table tr:has-text("caisse1")');
  check('Utilisateurs : liste chargée (caissier avec ses ventes)', (await win.locator('.users-table tr', { hasText: 'caisse1' }).innerText()).includes('2'));
  await win.locator('button', { hasText: 'Nouvel utilisateur' }).click();
  const fields = win.locator('.modal input.input');
  await fields.nth(0).fill('Leila Haddad');
  await fields.nth(1).fill('leila');
  await win.locator('.role-pick button', { hasText: 'Caissier' }).click();
  await win.fill('.modal input[type=password]', 'Leila-2026');
  await win.waitForTimeout(150);
  await win.screenshot({ path: join(shots, '18-utilisateur-nouveau-1920.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.users-table tr:has-text("leila")');
  await win.locator('.users-table tr', { hasText: 'leila' }).locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal input.input').nth(0).fill('Leila Haddad Ben Amor');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.users-table tr:has-text("Leila Haddad Ben Amor")');
  const { rows: [leila] } = await admin.query(`SELECT display_name, role FROM users WHERE username = 'leila'`);
  check('Utilisateurs : création puis modification enregistrées', leila?.display_name === 'Leila Haddad Ben Amor' && leila.role === 'caissier');
  await win.waitForSelector('.session-row');
  check('Utilisateurs : sessions ouvertes listées (session courante marquée)', (await win.locator('.session-row', { hasText: 'cette session' }).count()) === 1);
  await win.screenshot({ path: join(shots, '11-utilisateurs-1920.png') });
  await win.locator('.users-table tr', { hasText: 'leila' }).locator('button[title="Supprimer"]').click();
  await win.locator('.modal-foot .btn-danger').click();
  await win.waitForSelector('.users-table tr:has-text("leila")', { state: 'detached' });
  const { rows: [gone] } = await admin.query(`SELECT count(*)::int n FROM users WHERE username = 'leila'`);
  check('Utilisateurs : suppression d’un compte sans historique', gone.n === 0);
  await win.locator('.users-table tr', { hasText: 'caisse1' }).locator('button[title="Supprimer"]').click();
  await win.locator('.modal-foot .btn-danger').click();
  await win.waitForSelector('.modal .notice.danger');
  check('Utilisateurs : suppression refusée pour un compte avec ventes', (await win.locator('.modal .notice.danger').innerText()).includes('désactivez'));
  await win.keyboard.press('Escape');

  // Mon profil : nom affiché et mot de passe
  await win.locator('.nav-user').click();
  await win.locator('.menu-link', { hasText: 'Mon profil' }).click();
  await win.waitForSelector('.modal-head h2:has-text("Mon profil")');
  await win.waitForTimeout(500);
  await win.screenshot({ path: join(shots, '22-mon-profil-1920.png') });
  await win.locator('.modal input:not([type=password])').fill('Amel B. Salah');
  await win.locator('.modal input[type=password]').nth(0).fill('faux-mot');
  await win.locator('.modal input[type=password]').nth(1).fill('Nouveau-2026');
  await win.locator('.modal input[type=password]').nth(2).fill('Nouveau-2026');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal .notice.danger');
  check('Mon profil : mot de passe actuel exigé', (await win.locator('.modal .notice.danger').innerText()).includes('actuel incorrect'));
  await win.locator('.modal input[type=password]').nth(0).fill(PASSWORD);
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  check('Mon profil : nom mis à jour sans déconnexion', (await win.locator('.nav-user').getAttribute('aria-label')) === 'Session de Amel B. Salah');

  // Menu de session : « Poste et imprimante » retiré, les autres entrées restent
  await win.locator('.nav-user').click();
  await win.waitForSelector('.user-menu');
  const links = await win.locator('.menu-link').allInnerTexts();
  check('Menu de session sans « Poste et imprimante »', links.length === 2 && !links.some((t) => t.includes('imprimante')), links.join(', '));
  await win.screenshot({ path: join(shots, '24-menu-session-1920.png') });

  // Sécurité du renderer
  const exposed = await win.evaluate(() => ({ require: typeof window.require, process: typeof window.process, bridge: Object.keys(window.jarmonie ?? {}) }));
  check('Renderer isolé : ni require ni process, pont limité', exposed.require === 'undefined' && exposed.process === 'undefined', `pont : ${exposed.bridge.join(', ')}`);
} finally {
  await app?.close().catch(() => undefined);
  if (userData) setTimeout(() => rmSync(userData, { recursive: true, force: true, maxRetries: 5 }), 1500);
  proxy?.close();
  if (api) spawn('taskkill', ['/pid', String(api.pid), '/T', '/F'], { shell: true });
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
  await admin.end();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} vérifications réussies. Captures : docs/captures/`);
process.exit(failed ? 1 : 0);
