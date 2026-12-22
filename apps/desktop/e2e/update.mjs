// Mise à jour chez le client : l'ancienne version crée des données, la nouvelle ouvre le même dossier.
//   node apps/desktop/e2e/update.mjs <ancien app.asar> <nouvel app.asar>
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [before, after] = process.argv.slice(2).map((p) => resolve(p));
const userData = mkdtempSync(join(tmpdir(), 'jm-maj-'));
let app, win, failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? '✔' : '✘'} ${name}${extra ? ' — ' + extra : ''}`); };
const open = async (target) => {
  app = await electron.launch({ args: [`--user-data-dir=${userData}`, target], env: { ...process.env, JARMONIE_USER_DATA: userData } });
  win = await app.firstWindow();
  await win.waitForSelector('.login');
};
const login = async () => {
  await win.waitForSelector('text=Ouverture de session');
  await win.fill('input[autocomplete=username]', 'patron');
  await win.fill('input[type=password]', 'Cafe-2026');
  await win.keyboard.press('Enter');
  await win.waitForSelector('.product');
};
const api = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.jarmonie.api.request(m, p, b), [method, path, body]);
  if (!r.ok) throw new Error(`${method} ${path} : ${JSON.stringify(r)}`);
  return r.data;
};
/** Tout ce que l'ancienne version renvoyait est identique ; la nouvelle peut ajouter des champs. */
const same = (a, b) => (a && typeof a === 'object' ? !!b && Object.keys(a).every((k) => same(a[k], b[k])) && (!Array.isArray(a) || a.length === b.length) : a === b);
const state = async () => ({
  products: (await api('GET', '/products?includeInactive=true')).products,
  categories: (await api('GET', '/categories')).categories,
  users: (await api('GET', '/users')).users.map((u) => [u.username, u.role, u.active]),
  movements: (await api('GET', '/stock/movements?limit=60')).movements,
  cash: (await api('GET', '/cash/current')).session,
});
try {
  await open(before);
  await win.fill('input[name=displayName]', 'Patron');
  await win.fill('input[name=username]', 'patron');
  await win.fill('input[name=password]', 'Cafe-2026');
  await win.fill('input[name=again]', 'Cafe-2026');
  await win.locator('button.btn-primary').click();
  await login();
  const { product } = await api('POST', '/products', { sku: 'CLIENT-1', name: 'Produit du client', price: 7000, initialStock: 9 });
  await api('POST', '/cash/open', { openingFloat: 100000 });
  const { sale } = await api('POST', '/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: product.id, quantity: 2 }], discount: { type: 'none' }, payment: { method: 'especes', cashReceived: 20000 }, expectedTotal: 14000 });
  const old = await state();
  check('Ancienne version : matières premières sans stock', (await api('GET', '/categories')).categories.every((c) => !('stock' in c)), await app.evaluate(({ app: a }) => a.getVersion()));
  await app.close();

  await open(after);
  check('Nouvelle version : aucun compte à recréer', (await win.locator('text=Compte du propriétaire').count()) === 0, await app.evaluate(({ app: a }) => a.getVersion()));
  await login();
  const now = await state();
  for (const k of Object.keys(old)) check(`Conservé à l’identique : ${k}`, same(old[k], now[k]));
  const kept = (await api('GET', `/sales/${sale.id}`)).sale;
  check('Conservé à l’identique : ticket de vente', same(sale, kept), kept.ticketNumber);
  check('Produits existants : toujours comptés à la pièce', now.products.every((p) => p.unit === null && p.unitQuantity === 1));
  check('Nouvelles fonctions présentes : personnel', (await win.locator('.nav-item', { hasText: 'Personnel' }).count()) === 1 && (await api('GET', '/hr/board')).employees.length === 0);
  check('Chaque produit garde sa matière première, aucune consommation ajoutée', now.products.every((p) => (p.categories[0]?.categoryId ?? null) === p.categoryId && p.categories.every((c) => c.quantity === 0)) && now.categories.every((c) => c.stock === null));
  const r = await api('POST', '/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: product.id, quantity: 1 }], discount: { type: 'coupon', value: 10 }, payment: { method: 'carte' }, expectedTotal: 6300 });
  check('Vente avec ticket de réduction sur les anciennes données', r.sale.discountLabel === 'Ticket de réduction 10 %', r.sale.ticketNumber);
} catch (e) { failed++; console.error('✘ Interrompu :', e.message); } finally {
  await app?.close().catch(() => undefined);
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
