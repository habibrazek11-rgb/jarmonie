// Deux postes sur le même serveur : API compilée comme chez l'hébergeur + deux applications Electron + schéma PostgreSQL jetable.
//   node apps/desktop/e2e/postes.mjs [dossier de l'API compilée]   (nécessite TEST_DATABASE_URL et `npm run build:desktop`)
import { _electron as electron } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
const keys = generateKeyPairSync('ed25519');
const updateKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
let files;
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
    const app = await electron.launch({ args: [`--user-data-dir=${dir}`, join(root, 'apps/desktop')], env: { ...process.env, JARMONIE_USER_DATA: dir, JARMONIE_UPDATE_KEY: updateKey } });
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
  await nav(a, 'Catégories');
  await a.fill('.page input', 'Glaces'); // liste paginée : la nouvelle catégorie est en dernière page
  await call(b, 'POST', '/categories', { name: 'Glaces du poste 2', color: 'ink' });
  check('Catégorie créée sur le poste 2 : visible sur le poste 1', ...(await sees(a, 'Glaces du poste 2')));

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

  // Bouton « Mise à jour » : données relues, nouvelle version vérifiée puis téléchargée.
  const shot = (w, n) => w.screenshot({ path: join(root, 'docs/captures', n) });
  const button = b.locator('.page-head .btn', { hasText: 'Mise à jour' });
  const modal = b.locator('.modal');
  const install = modal.locator('.btn', { hasText: 'Installer maintenant' });
  const close = async () => { await modal.locator('.modal-foot .btn').first().click(); await modal.waitFor({ state: 'detached' }); };
  await button.click();
  await modal.locator('text=Application à jour').waitFor();
  await modal.locator('text=Données à jour').waitFor();
  check('Mise à jour sans nouvelle version : données et application à jour', (await install.count()) === 0);
  await shot(b, '49-mise-a-jour-a-jour.png');
  await close();

  const setup = randomBytes(3_000_000);
  let served = setup;
  files = http.createServer((_q, r) => { r.writeHead(200); r.end(served); }).listen(8796);
  const publish = async (over = {}) => {
    const r = { version: '9.1.0', url: 'http://localhost:8796/setup', size: setup.length, sha256: createHash('sha256').update(setup).digest('hex'), notes: 'Bouton de mise à jour\nCorrections' };
    const signature = sign(null, Buffer.from(JSON.stringify([r.version, r.url, r.size, r.sha256, r.notes])), keys.privateKey).toString('base64');
    await admin.query(`INSERT INTO ${schema}.settings (key, value) VALUES ('app_release', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ ...r, signature, ...over })]);
  };
  await publish({ url: 'http://localhost:8796/autre' });
  await button.click();
  await modal.locator('text=pas signée par le propriétaire').waitFor();
  check('Version modifiée par un tiers : refusée', (await install.count()) === 0);
  await close();

  await publish();
  await nav(b, 'Vente');
  await b.locator('.product:not([disabled])').first().click();
  await nav(b, 'Utilisateurs');
  await b.locator('text=Mise à jour disponible').waitFor();
  check('Nouvelle version : le bouton l’annonce tout seul', true);
  await button.click();
  await install.waitFor();
  check('Vente en cours : installation bloquée', await install.isDisabled());
  await close();
  await nav(b, 'Vente');
  await b.locator('[aria-label="Vider le panier"]').click();
  await b.locator('.modal .btn-danger').click();
  await nav(b, 'Utilisateurs');
  await button.click();
  await install.waitFor();
  await shot(b, '50-mise-a-jour-disponible.png');
  served = Buffer.concat([setup.subarray(0, -1), Buffer.from([setup.at(-1) ^ 1])]);
  await install.click();
  await modal.locator('text=rien n’a été installé').waitFor();
  check('Fichier abîmé pendant le téléchargement : rien n’est installé', true);
  served = setup.subarray(0, 1000);
  await install.click();
  await b.waitForTimeout(800);
  check('Téléchargement incomplet : rien n’est installé', /incomplet|interrompu/.test(await modal.innerText()));
  served = setup;
  const ready = join(tmpdir(), 'jarmonie-mise-a-jour', 'JarMonie-Setup-9.1.0.exe');
  await install.click();
  await modal.locator('text=Installation en cours').waitFor();
  check('Bonne version : téléchargée, vérifiée, prête à installer', existsSync(ready) && readFileSync(ready).equals(setup));
  rmSync(join(tmpdir(), 'jarmonie-mise-a-jour'), { recursive: true, force: true });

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
  files?.close();
  api?.kill();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
  await admin.end();
  for (const d of dirs) try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }); } catch { /* fichiers encore ouverts */ }
}
console.log(`\n${ok}/${ok + ko} vérifications réussies.`);
process.exit(ko ? 1 : 0);
