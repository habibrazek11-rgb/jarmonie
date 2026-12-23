// Version autonome (celle de Setup.exe), Internet coupé : premier démarrage → vente → arrêt brutal → reprise →
// photo → sauvegarde → restauration.   npm run test:local
// Argument facultatif : chemin de l'application à tester, par exemple release/windows/win-unpacked/resources/app.asar
import { _electron as electron } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const target = process.argv[2] ? resolve(process.argv[2]) : join(root, 'apps/desktop');
const shots = join(root, 'docs/captures');
const tmp = mkdtempSync(join(tmpdir(), 'jm-local-e2e-'));
const netLog = join(tmp, 'reseau.log');
const userData = join(tmp, 'poste');
writeFileSync(netLog, '');
const catalogue = JSON.parse(readFileSync(join(root, 'apps/desktop/build/catalogue/catalogue.json'), 'utf8'));
const sellable = catalogue.products.find((p) => p.active && p.price_millimes > 0 && p.stock >= 2 && p.barcode);

let failed = 0;
let total = 0;
const check = (name, ok, extra = '') => { total++; if (!ok) failed++; console.log(`${ok ? '✔' : '✘'} ${name}${extra ? ' — ' + extra : ''}`); };
const expected = new Set();
let app;
let win;
const launch = async () => {
  const t = Date.now();
  app = await electron.launch({
    args: ['-r', join(root, 'apps/desktop/e2e/no-network.cjs'), `--user-data-dir=${userData}`, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', target],
    env: { ...process.env, JARMONIE_USER_DATA: userData, JM_NET_LOG: netLog },
  });
  app.process().stderr.on('data', (d) => { const s = String(d); if (/\[jarmonie\]|\[sauvegarde\]|Error/.test(s)) process.stderr.write(s); });
  win = await app.firstWindow();
  // Une fermeture inattendue doit être expliquée : clic sur la croix (position de la souris), moteur arrêté ou code de sortie.
  const proc = app.process();
  const log = [];
  app.on('console', (m) => { if (m.text().startsWith('[fermeture]')) log.push(m.text()); });
  proc.once('exit', (code, signal) => { if (!expected.has(proc)) console.log(`  fermeture inattendue : code ${code}, signal ${signal}`, log.join(' | ')); });
  await app.evaluate(({ app: a, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.hookWindowMessage(0x0112, (wp, lp) => { if ((wp.readUInt32LE(0) & 0xfff0) === 0xf060) console.log(`[fermeture] demande de Windows ou de l'utilisateur, souris ${lp.readInt16LE(0)},${lp.readInt16LE(2)}, fenêtre ${JSON.stringify(w.getBounds())}`); });
    w.on('close', () => console.log('[fermeture] fenêtre'));
    w.webContents.on('render-process-gone', (_e, d) => console.log('[fermeture] moteur', d.reason, d.exitCode));
    a.on('child-process-gone', (_e, d) => console.log('[fermeture] processus', d.type, d.reason, d.exitCode));
    process.on('uncaughtException', (e) => console.log('[fermeture] erreur', e.message));
  });
  await win.waitForSelector('.login');
  return ((Date.now() - t) / 1000).toFixed(1) + ' s';
};
const login = async () => {
  await win.waitForSelector('text=Ouverture de session');
  await win.fill('input[autocomplete=username]', 'patron');
  await win.fill('input[type=password]', 'Cafe-2026');
  const t = Date.now();
  await win.keyboard.press('Enter');
  await win.waitForSelector('.product');
  return Date.now() - t;
};
const nav = (label) => win.locator('.nav-item', { hasText: label }).click();
const scan = async (code) => { await win.waitForTimeout(250); await win.keyboard.type(code, { delay: 4 }); await win.keyboard.press('Enter'); await win.waitForTimeout(400); };
const api = (path) => win.evaluate((p) => window.jarmonie.api.request('GET', p), path).then((r) => r.data);
const stock = async () => (await api(`/products/by-barcode/${sellable.barcode}`)).product.stock;
const menu = async (label) => { await win.locator('.nav-user').click(); await win.locator('.menu-link', { hasText: label }).click(); };
const stubDialogs = (file) => app.evaluate(({ dialog }, f) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  dialog.showMessageBox = async () => ({ response: 1 });
}, file);

try {
  const t1 = await launch();
  await win.waitForSelector('text=Compte du propriétaire');
  check('Premier démarrage sans Internet : création du compte proposée', true, t1);
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.unmaximize(); b.setContentSize(1366, 728); });
  await win.waitForTimeout(500);
  await win.screenshot({ path: join(shots, '25-premier-demarrage.png') });
  const box = await win.locator('button:has-text("Reprendre une sauvegarde")').boundingBox();
  const logo = await win.locator('.login-logo').boundingBox();
  check('Premier démarrage : tout est visible sans défiler en 1366 × 768', box.y + box.height <= 728 && logo.y >= 0, `${Math.round(logo.y)} → ${Math.round(box.y + box.height)} px`);
  await win.fill('input[name=displayName]', 'Patron Test');
  await win.fill('input[name=username]', 'patron');
  await win.fill('input[name=password]', 'Cafe-2026');
  await win.fill('input[name=again]', 'autre');
  await win.locator('button.btn-primary').click();
  check('Mots de passe différents refusés', (await win.locator('.notice.danger').innerText()).includes('différents'));
  await win.fill('input[name=again]', 'Cafe-2026');
  await win.locator('button.btn-primary').click();
  // Compte créé lors d'un essai, aucune vente : la page de connexion permet de recommencer la première utilisation.
  await win.waitForSelector('text=Ouverture de session');
  const again = win.locator('button', { hasText: 'Première utilisation' });
  await again.waitFor();
  await win.screenshot({ path: join(shots, '47-connexion-premiere-utilisation.png') });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await again.click();
  await win.waitForTimeout(400);
  check('Repartir de zéro annulé : rien ne change', (await win.locator('text=Ouverture de session').count()) === 1);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await again.click();
  await win.waitForSelector('text=Compte du propriétaire');
  const kept = readdirSync(join(userData, 'donnees'));
  check('Compte déjà présent : « Première utilisation » ramène à la création du compte, anciennes données gardées', kept.some((f) => f.startsWith('base-ancienne-')) && kept.includes('sauvegardes'));
  await win.fill('input[name=displayName]', 'Patron Test');
  await win.fill('input[name=username]', 'patron');
  await win.fill('input[name=password]', 'Cafe-2026');
  await win.fill('input[name=again]', 'Cafe-2026');
  await win.locator('button.btn-primary').click();
  await login();
  const products = (await api('/products')).products;
  check('Catalogue livré chargé avec prix et stocks', products.length === catalogue.products.filter((p) => p.active).length && (await stock()) === sellable.stock, `${products.length} produits`);

  const withPhoto = products.find((p) => p.imageUrl);
  if (withPhoto) {
    await nav('Produits');
    await win.locator('.search input, input[type=search], .page input').first().fill(withPhoto.sku);
    await win.waitForTimeout(700);
    check('Photo livrée affichée depuis le PC', await win.evaluate((u) => [...document.images].some((i) => i.src === u && i.naturalWidth > 0), withPhoto.imageUrl), withPhoto.imageUrl.slice(0, 22) + '…');
  }

  await nav('Caisse');
  await win.locator('.quick-cash .btn').nth(2).click();
  await win.locator('button:has-text("Ouvrir la caisse")').last().click();
  await win.waitForSelector('text=Espèces attendues dans le tiroir');
  await nav('Vente');
  await win.waitForSelector('.product');
  await scan(sellable.barcode);
  check('Scan : produit ajouté au panier', (await win.locator('.cart-line').count()) === 1, sellable.barcode);
  await win.locator('.btn-checkout').click();
  await win.locator('button:has-text("Exact")').click();
  await win.locator('button:has-text("Valider l’encaissement")').click();
  await win.waitForSelector('text=Nouvelle vente');
  check('Vente encaissée, stock diminué', (await stock()) === sellable.stock - 1);
  // Ticket : contenu de 64 mm (bords non coupés à l'impression), logo et pied de ticket en noir gras.
  const tk = await win.evaluate(() => {
    const t = document.querySelector('.ticket-preview .ticket');
    const f = t.querySelector('.footer');
    const logo = t.querySelector('.logo');
    return { w: parseFloat(getComputedStyle(t).width), footer: f && getComputedStyle(f).fontWeight, logo: logo ? getComputedStyle(logo).filter : 'aucun' };
  });
  check('Ticket : 64 mm de large, pied en gras, logo en noir plein', Math.abs(tk.w - 241.9) < 1 && Number(tk.footer) >= 700 && (tk.logo === 'aucun' || tk.logo.startsWith('brightness(0)')), JSON.stringify(tk));
  await win.locator('button:has-text("Nouvelle vente")').click();
  await win.waitForSelector('.modal', { state: 'detached' });

  // Vente en attente : le client part chercher un article, on sert le suivant, puis on reprend sa vente.
  await scan(sellable.barcode);
  await win.locator('.cart-head button', { hasText: 'Mettre en attente' }).click();
  check('Mise en attente : panier vidé, vente gardée de côté', (await win.locator('.cart-line').count()) === 0 && (await win.locator('.parked-sale').count()) === 1);
  // Client suivant : deux autres articles en stock.
  const others = (await api('/products')).products.filter((p) => p.id !== sellable.id && p.active !== false && p.price > 0 && p.barcode
    && !p.categories?.some((c) => c.quantity > 0) && (!p.trackStock || p.stock >= (p.unitQuantity || 1))).slice(0, 2);
  for (const o of others) await scan(o.barcode);
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '02b-vente-en-attente.png') });
  await win.locator('.parked-sale').first().click();
  const swapped = await win.locator('.parked-sale').first().innerText();
  check('Reprise avec un panier en cours : les deux ventes sont échangées, rien n’est perdu',
    (await win.locator('.cart-line input').inputValue()) === '1' && (await win.locator('.parked-sale').count()) === 1 && swapped.includes('2 art.'), `${others.map((o) => o.name).join(' + ')} · ${swapped.replace(/\s+/g, ' ')}`);
  await win.locator('.cart-head button[aria-label="Vider le panier"]').click();
  await win.locator('.modal button', { hasText: 'Vider le panier' }).click();
  await win.locator('.parked-sale').first().click();
  check('Vente reprise sur un panier vide : plus rien en attente, ses 2 articles retrouvés', (await win.locator('.parked-sale').count()) === 0 && (await win.locator('.cart-line').count()) === 2);
  for (let i = 0; i < 3; i++) { await win.locator('.cart-head button', { hasText: 'Mettre en attente' }).click(); if (i < 2) await scan(sellable.barcode); }
  check('Au plus 3 ventes en attente', (await win.locator('.parked-sale').count()) === 3 && await win.locator('.cart-head button', { hasText: 'Mettre en attente' }).isDisabled());
  for (let i = 0; i < 3; i++) {
    await win.locator('.parked-sale').first().click();
    await win.locator('.cart-head button[aria-label="Vider le panier"]').click();
    await win.locator('.modal button', { hasText: 'Vider le panier' }).click();
  }
  check('Ventes en attente vidées, stock inchangé (rien n’est vendu avant l’encaissement)', (await win.locator('.parked-sale').count()) === 0 && (await stock()) === sellable.stock - 1);

  // Arrêt brutal, sans fermeture propre : équivalent d'une coupure de courant pour le programme.
  expected.add(app.process());
  const gone = new Promise((r) => app.process().once('exit', r));
  spawnSync('taskkill', ['/pid', String(app.process().pid), '/T', '/F']);
  await gone;
  const t2 = await launch();
  await login();
  const cash = (await api('/cash/current')).session;
  check('Après un arrêt brutal : vente, stock et caisse ouverte retrouvés', (await stock()) === sellable.stock - 1 && cash?.salesCount === 1, `redémarrage ${t2}`);

  const usb = join(tmp, 'cle-usb.jmsauv');
  await stubDialogs(usb);
  await menu('Sauvegarde');
  await win.waitForSelector('.modal-head h2:has-text("Sauvegarde")');
  await win.waitForTimeout(500);
  await win.screenshot({ path: join(shots, '26-sauvegarde.png') });
  await win.locator('.modal button:has-text("clé USB")').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  check('Sauvegarde écrite et relue', existsSync(usb), `${Math.round(readFileSync(usb).length / 1024)} Ko`);

  // Nouvelle photo, enregistrée sur le poste.
  const png = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#b33' } }).png().toBuffer();
  const photo = await win.evaluate(async ({ bytes, id }) => {
    const up = await window.jarmonie.photos.upload('t', new Uint8Array(bytes), 'image/png');
    const p = (await window.jarmonie.api.request('GET', '/products')).data.products.find((x) => x.id === id);
    const r = await window.jarmonie.api.request('PUT', `/products/${id}`, { sku: p.sku, barcode: p.barcode, name: p.name, variant: p.variant, categoryId: p.categoryId, price: p.price, photoUploadId: up.data.uploadId });
    const img = new Image();
    img.src = r.data.product.imageUrl;
    await img.decode();
    return { url: img.src, w: img.naturalWidth };
  }, { bytes: [...png], id: sellable.id });
  check('Nouvelle photo enregistrée et affichée sans Internet', photo.w === 320, photo.url.slice(0, 22) + '…');

  await win.evaluate(() => window.jarmonie.api.request('POST', '/categories', { name: 'Après sauvegarde', color: 'ink' }));
  await menu('Sauvegarde');
  await win.locator('.modal button:has-text("Restaurer")').click();
  await win.waitForSelector('text=Ouverture de session');
  await login();
  const cats = (await api('/categories')).categories.map((c) => c.name);
  check('Restauration : retour exact à la sauvegarde', !cats.includes('Après sauvegarde') && (await stock()) === sellable.stock - 1, `${cats.length} matières premières`);

  await win.evaluate(() => window.jarmonie.auth.logout());
  const denied = await win.evaluate(() => window.jarmonie.local.backup());
  check('Sauvegarde refusée sans administrateur connecté', !denied.ok && denied.error.includes('administrateur'));

  expected.add(app.process());
  await app.close();
  app = null;
  const auto = readdirSync(join(userData, 'donnees', 'sauvegardes'));
  check('Fermeture normale : sauvegarde automatique faite', auto.length > 0, `${auto.length} fichier(s)`);
  const t3 = await launch();
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.unmaximize(); b.setContentSize(1366, 728); });
  await win.waitForTimeout(600);
  const hidden = (await win.locator('button', { hasText: 'Première utilisation' }).count()) === 0;
  const refusedReset = await win.evaluate(() => window.jarmonie.local.startOver());
  check('Après la première vente : page de connexion seule, remise à zéro refusée', hidden && !refusedReset.ok);
  const ms = await login();
  check('Connexion : écran de vente complet en moins d’une seconde', ms < 1000, `${ms} ms ; ouverture de l'application ${t3}`);
  check('Redémarrage après fermeture normale', (await stock()) === sellable.stock - 1);

  // Lecture du catalogue impossible : jamais « 0 produit », un message et une reprise.
  await app.evaluate(({ ipcMain }) => {
    const h = ipcMain._invokeHandlers;
    const api = h.get('api:request'); const signIn = h.get('auth:login');
    globalThis.jmBroken = true;
    h.set('api:request', (e, m, p, b) => (globalThis.jmBroken && String(p).startsWith('/products') ? { ok: false, kind: 'http', status: 500, error: { code: 'DB_OUTDATED', message: 'La base de données doit être mise à jour.' } } : api(e, m, p, b)));
    h.set('auth:login', async (...a) => { const r = await signIn(...a); return globalThis.jmBroken && r.ok ? { ...r, data: { ...r.data, start: null } } : r; });
  });
  await win.locator('.nav-user').click();
  await win.locator('button', { hasText: 'Se déconnecter' }).click();
  await win.fill('input[autocomplete=username]', 'patron');
  await win.fill('input[type=password]', 'Cafe-2026');
  await win.keyboard.press('Enter');
  await win.waitForSelector('.nav-item');
  await nav('Produits');
  const lost = await win.waitForSelector('text=Vos données n’ont pas pu être chargées', { timeout: 5000 }).then(() => true, () => false);
  await win.screenshot({ path: join(shots, '46-donnees-non-chargees.png') });
  check('Chargement impossible : message clair, jamais « 0 produit »', lost && (await win.locator('text=Aucun produit').count()) === 0);
  await app.evaluate(() => { globalThis.jmBroken = false; });
  await win.locator('button', { hasText: 'Réessayer' }).click();
  check('Réessayer : les produits reviennent', await win.waitForSelector('.admin-card', { timeout: 5000 }).then(() => true, () => false));
  await nav('Vente');

  // Alertes de stock et ticket de réduction.
  const p = (await api(`/products/by-barcode/${sellable.barcode}`)).product;
  const setStock = async (value) => {
    await win.evaluate((b) => window.jarmonie.api.request('POST', '/stock/adjustments', b), { productId: p.id, mode: 'set', value, reason: 'inventaire', note: null });
    await nav('Stocks');
    await win.locator('button:has-text("Actualiser")').click();
    await win.waitForTimeout(700);
  };
  const setStockApi = (value) => win.evaluate((b) => window.jarmonie.api.request('POST', '/stock/adjustments', b), { productId: p.id, mode: 'set', value, reason: 'inventaire', note: null });
  const badge = async () => Number(await win.locator('.nav-alerts .nav-badge').innerText().catch(() => '0'));
  await setStock(p.lowStockThreshold + 1);
  const quiet = await badge();
  await nav('Vente');
  await win.waitForSelector('.product');
  await scan(sellable.barcode);
  await win.locator('.btn-checkout').click();
  await win.locator('button:has-text("Exact")').click();
  await win.locator('.coupon').click();
  check('Ticket de réduction : total recalculé, montant « Exact » effacé',
    (await win.locator('.pay-total').innerText()).includes('dont remise') && (await win.locator('.cash-input').inputValue()) === '');
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '27-ticket-reduction.png') });
  const fits = await win.evaluate(() => { const b = document.querySelector('.modal-body'); return b.scrollHeight <= b.clientHeight + 1; });
  check('Encaissement : tout est visible sans défiler en 1366 × 768', fits);
  await win.locator('.coupon').click();
  check('Ticket de réduction retiré : total d’origine', !(await win.locator('.pay-total').innerText()).includes('dont remise'));
  await win.locator('.coupon').click();
  await win.locator('button:has-text("Exact")').click();
  await win.locator('button:has-text("Valider l’encaissement")').click();
  await win.waitForSelector('text=Nouvelle vente');
  check('Ticket imprimé : « Ticket de réduction 10 % »', (await win.locator('.ticket-preview').innerText()).includes('Ticket de réduction 10 %'));
  const lowToast = await win.waitForSelector('.toast:has-text("Stock bas :")', { timeout: 5000 }).then((t) => t.innerText(), () => '');
  check('Notification au passage en stock bas, cloche à jour', lowToast.includes(`reste ${p.lowStockThreshold}`) && (await badge()) === quiet + 1, lowToast);
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '28-notification-stock.png') });
  await win.keyboard.press('n');
  await win.waitForSelector('text=Panier vide');
  await setStock(0);
  check('Notification de rupture', (await win.locator('.toast', { hasText: 'Rupture de stock' }).count()) === 1);
  await win.locator('.nav-alerts').click();
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '29-alertes-stock.png') });
  check('Barre de navigation sans défilement en 1366 × 768', await win.evaluate(() => { const n = document.querySelector('.nav'); return n.scrollHeight <= n.clientHeight + 1; }));
  await win.locator('.alert-row', { hasText: p.sku }).click();
  check('Alerte → fiche du produit dans Stocks', (await win.locator('.table tbody tr[aria-selected=true]').innerText()).includes(p.sku));

  // Catégories : unité et stock propre, produit à plusieurs catégories, vente qui retire de chaque stock.
  const size = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 728));
  await size();
  await setStockApi(50);
  await nav('Matières premières');
  const catName = p.categoryName;
  const category = async (name) => (await api('/categories?includeInactive=true')).categories.find((c) => c.name === name);
  await win.locator('.cat-card', { hasText: catName }).locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal select[aria-label="Unité de stock"]').selectOption('kg');
  await win.fill('input[aria-label="Stock de la matière première"]', '1,1');
  await win.fill('input[aria-label="Seuil de la matière première"]', '0,5');
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '30-categorie-unite.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const g = (await api(`/products/by-barcode/${sellable.barcode}`)).product;
  const k1 = await category(catName);
  check('Matière première modifiée : unité, stock et seuil enregistrés', k1.unit === 'kg' && k1.stock === 1100 && k1.lowStockThreshold === 500, `${k1.stock} g`);
  check('Produits déjà dans la matière première : consommation lue dans « 250 g », stock du produit inchangé', g.categories[0].quantity === 250 && g.stock === 50 && g.unit === null);

  await win.locator('button', { hasText: 'Nouvelle matière première' }).click();
  await win.locator('.modal input.input').first().fill('Lait');
  await win.locator('.modal select[aria-label="Unité de stock"]').selectOption('ml');
  await win.fill('input[aria-label="Stock de la matière première"]', '2000');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(shots, '38-categories-stock.png') });

  await nav('Produits');
  await win.locator('button', { hasText: 'Nouveau produit' }).click();
  await win.locator('.modal input.input').nth(0).fill('Café crème');
  await win.locator('.modal input.input').nth(1).fill('200 g');
  await win.locator('.modal input.input').nth(2).fill('CAFE-200');
  await win.fill('input[aria-label="Prix de vente en TND"]', '7,5');
  const pick = (name) => win.locator('.cat-picks .chip', { hasText: name }).click();
  await pick(catName);
  await pick('Lait');
  const suggested = await win.locator(`input[aria-label="Consommé de ${catName}"]`).inputValue();
  check('Nouveau produit : deux matières premières choisies, 200 g lus dans « 200 g »', suggested === '200' && (await win.locator('.cat-use:not(.head)').count()) === 2, `${suggested} g`);
  await win.fill('input[aria-label="Stock initial"]', '40');
  await win.locator('.modal-foot .btn-primary').click();
  check('Quantité de lait manquante : demandée avant d’enregistrer', (await win.locator('.modal .notice.danger').innerText()).includes('Lait'));
  await win.fill('input[aria-label="Consommé de Lait"]', '150');
  await win.locator('.cat-uses').scrollIntoViewIfNeeded();
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '31-produit-unite.png') });
  await win.locator('.modal-foot .btn-primary').click();
  const refused = (await win.locator('.modal .notice.danger').innerText()).replace(/\s+/g, ' ');
  check('40 articles × 200 g pour 1,1 kg : refusé avant d’enregistrer, avec le maximum possible', refused.includes(`Stock de « ${catName} » insuffisant`) && (await win.locator('.cat-use-stock .field-error').first().innerText()).includes('5 au maximum'), refused);
  await win.locator('.cat-when button', { hasText: 'À chaque vente' }).click();
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });

  // Prix d'achat, remise fournisseur et marge : la marge propose le prix de vente. Famille retrouvée en caisse.
  await win.locator('button', { hasText: 'Nouveau produit' }).click();
  await win.locator('.modal input.input').nth(0).fill('Miel de thym');
  await win.locator('.modal input.input').nth(1).fill('250 g');
  await win.locator('.modal input.input').nth(2).fill('MIEL-250');
  await win.fill('.modal input[list=product-families]', 'Miel');
  await win.fill('input[aria-label="Prix d’achat en TND"]', '10');
  await win.fill('input[aria-label="Remise fournisseur en pour cent"]', '15');
  await win.fill('input[aria-label="Marge en pour cent"]', '30');
  const proposed = await win.locator('input[aria-label="Prix de vente en TND"]').inputValue();
  const priceSummary = (await win.locator('.pricing-summary').innerText()).replace(/\s+/g, ' ');
  check('Prix d’achat 10 − 15 % = 8,500 net ; marge 30 % → prix de vente 11,100 (arrondi au-dessus)', proposed === '11,100' && priceSummary.includes('8,500') && priceSummary.includes('2,600'), `${proposed} · ${priceSummary}`);
  await win.fill('input[aria-label="Prix de vente en TND"]', '12');
  check('Prix de vente saisi : la marge se recalcule (12 / 8,5 → 41,18 %)', (await win.locator('input[aria-label="Marge en pour cent"]').inputValue()) === '41,18');
  await win.fill('input[aria-label="Marge en pour cent"]', '30');
  await win.fill('input[aria-label="Stock initial"]', '5');
  await win.locator('.pricing').scrollIntoViewIfNeeded();
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '41-produit-prix-achat.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const miel = (await api('/products?q=MIEL-250')).products[0];
  check('Produit enregistré : prix d’achat 10, remise 1,500, prix 11,100, famille Miel', miel.purchasePrice === 10000 && miel.purchaseDiscount === 1500 && miel.price === 11100 && miel.family === 'Miel');
  await win.fill('input[aria-label="Filtrer les produits"]', 'miel');
  check('Carte produit : marge affichée sous le prix', (await win.locator('.admin-card', { hasText: 'Miel de thym' }).innerText()).includes('marge 30,59 %'));
  await win.screenshot({ path: join(shots, '43-produits-famille.png') });
  await win.fill('input[aria-label="Filtrer les produits"]', '');

  await nav('Vente');
  await win.fill('.catalog .search input', 'miel');
  await win.waitForTimeout(300);
  check('Caisse : chercher « miel » trouve les produits de la famille Miel', await win.locator('.product', { hasText: 'Miel de thym' }).isVisible());
  await win.fill('.catalog .search input', '');
  await win.locator('.chip.family-chip', { hasText: 'Miel' }).click();
  check('Caisse : la famille Miel a son filtre', (await win.locator('.product').count()) === 1);
  check('Caisse : seulement les familles en boutons, plus les matières premières', (await win.locator('.catalog .chips .chip').count()) === 2);
  await win.locator('.chip', { hasText: 'Tous' }).click();

  // Réapprovisionnement à un nouveau prix d'achat : la marge est gardée et propose le nouveau prix de vente.
  await nav('Stocks');
  await win.locator('select[aria-label="Famille"]').selectOption('Miel');
  check('Stocks : la liste déroulante des familles affiche les produits de la famille', (await win.locator('.table tbody tr').count()) === 1
    && (await win.locator('.table tbody tr').first().innerText()).includes('Miel de thym'));
  await win.locator('select[aria-label="Famille"]').selectOption('');
  await win.fill('input[aria-label="Filtrer"]', 'MIEL-250');
  await win.locator('.table tbody tr', { hasText: 'Miel de thym' }).locator('button', { hasText: 'Mouvement' }).click();
  await win.locator('.modal .qty-wrap input').fill('6');
  await win.fill('.modal input[aria-label="Prix d’achat en TND"]', '12');
  const repriced = await win.locator('.modal input[aria-label="Prix de vente en TND"]').inputValue();
  check('Livraison à 12 − 15 % = 10,200 : même marge, prix de vente proposé 13,400', repriced === '13,400', repriced);
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '42-reappro-prix-achat.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const restocked = (await api('/products?q=MIEL-250')).products[0];
  const lastMove = (await api(`/stock/movements?limit=1&productId=${restocked.id}`)).movements[0];
  check('Réapprovisionnement : stock 11, prix d’achat 12, prix 13,400, coût 10,200 dans l’historique', restocked.stock === 11 && restocked.purchasePrice === 12000 && restocked.price === 13400 && lastMove.unitCost === 10200,
    `${restocked.stock} · ${restocked.price} · ${lastMove.unitCost}`);
  await win.fill('input[aria-label="Filtrer"]', '');

  await nav('Vente');
  await win.fill('.catalog .search input', 'CAFE-200');
  await win.locator('.product', { hasText: 'Café crème' }).click();
  await win.locator('.cart-line .qty input').fill('3');
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '32-vente-unite.png') });
  check('Vente : au moins 2 lignes de produits malgré 11 matières premières', (await win.evaluate(() => { const g = document.querySelector('.product-grid'); return g.clientHeight; })) > 380);
  const usesText = await win.locator('.cart-line .uses').innerText();
  check('Panier : quantités retirées de chaque matière première', usesText.includes('600 g') && usesText.includes('450 ml'), usesText);
  await win.locator('.cart-line .qty input').fill('9');
  check('Panier : limité par le stock de la matière première (1 100 g → 5 × 200 g)', (await win.locator('.cart-line .qty input').inputValue()) === '5');
  // Autre produit de la même catégorie : il ne reste que 100 g, pas assez pour 250 g.
  await scan(sellable.barcode);
  await win.waitForTimeout(300);
  check('Panier : la matière première est partagée entre les produits', (await win.locator('.cart-line').count()) === 1);
  await win.locator('.cart-line .qty input').fill('3');
  await win.locator('.btn-checkout').click();
  await win.locator('button:has-text("Exact")').click();
  await win.locator('button:has-text("Valider l’encaissement")').click();
  await win.waitForSelector('text=Nouvelle vente');
  const left = [(await category(catName)).stock, (await category('Lait')).stock, (await api('/products?q=CAFE-200')).products[0].stock];
  check('Vente de 3 : matière première 1 100 → 500 g, lait 2 000 → 1 550 ml, produit 40 → 37', left.join() === '500,1550,37', left.join(' / '));
  check('Notification : stock bas de la matière première', await win.waitForSelector(`.toast:has-text("matière première ${catName}")`, { timeout: 5000 }).then(() => true, () => false));
  await win.keyboard.press('n');
  await win.waitForSelector('text=Panier vide');
  await win.locator('.nav-alerts').click();
  await win.locator('.alert-row', { hasText: 'Matière première' }).first().click();
  await win.waitForTimeout(500);
  check('Alerte → matière première dans Stocks, avec ses mouvements', (await win.locator('.table tbody tr[aria-selected=true]').innerText()).includes(catName) && (await win.locator('.panel-side').innerText()).includes('0,6 kg'));
  await win.locator('.table tbody tr[aria-selected=true] button', { hasText: 'Mouvement' }).click();
  await win.locator('.modal .qty-wrap input').fill('2');
  await win.waitForTimeout(200);
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForTimeout(500);
  await win.screenshot({ path: join(shots, '39-stocks-categories.png') });
  check('Réapprovisionnement de la matière première : + 2 kg', (await category(catName)).stock === 2500);

  // Catégorie sans unité : unité, consommation et stock saisis directement dans la fiche produit.
  await nav('Produits');
  await win.locator('button', { hasText: 'Nouveau produit' }).click();
  await win.locator('.modal input.input').nth(0).fill('Café à la rose');
  await win.locator('.modal input.input').nth(2).fill('CAFE-ROSE');
  await win.fill('input[aria-label="Prix de vente en TND"]', '6');
  for (const name of ['Lait', 'Eaux florales', 'Chocolat']) await pick(name);
  check('Matière première sans unité : unité et consommation affichées dès le choix', (await win.locator('select[aria-label="Unité de Eaux florales"]').count()) === 1 && (await win.locator('input[aria-label="Consommé de Eaux florales"]').count()) === 1);
  await win.locator('select[aria-label="Unité de Eaux florales"]').selectOption('ml');
  await win.fill('input[aria-label="Consommé de Eaux florales"]', '30');
  await win.fill('input[aria-label="Stock de Eaux florales"]', '3000');
  await win.fill('input[aria-label="Consommé de Lait"]', '100');
  await win.locator('select[aria-label="Unité de Chocolat"]').selectOption('g');
  await win.fill('input[aria-label="Consommé de Chocolat"]', '15');
  await win.fill('input[aria-label="Stock initial"]', '10');
  await win.locator('.cat-box').scrollIntoViewIfNeeded();
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '40-produit-multi-categories.png') });
  check('Trois matières premières choisies, résumé de ce que retire une vente', /10 articles en stock : 1 000 ml de Lait \+ 300 ml de Eaux florales \+ 150 g de Chocolat\. Une vente retire ensuite 1 article/.test((await win.locator('.cat-sum').innerText()).replace(/\s+/g, ' ')), (await win.locator('.cat-sum').innerText()).split('\n').at(-1));
  check('Stock de chaque matière première après enregistrement, affiché avant de valider', (await win.locator('.stock-after').allInnerTexts()).join(' | ').replace(/\s+/g, ' ') === '550 ml après enregistrement | 2 700 ml après enregistrement', (await win.locator('.stock-after').allInnerTexts()).join(' | '));
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const rose = await category('Eaux florales');
  const choc = await category('Chocolat');
  check('Unité et stock enregistrés dans la matière première depuis la fiche produit', rose.unit === 'ml' && rose.stock === 2700 && choc.unit === 'g' && choc.stock === null);

  // Le stock des catégories suit les articles en stock du produit.
  const milk = async () => (await category('Lait')).stock;
  const rosePid = (await api('/products?q=CAFE-ROSE')).products[0].id;
  check('Produit créé : 10 articles prélevés aussitôt (lait 1 550 → 550 ml, eau florale 3 000 → 2 700 ml)', (await milk()) === 550);
  await nav('Stocks');
  await win.fill('input[aria-label="Filtrer"]', 'CAFE-ROSE');
  await win.locator('.table tbody tr button', { hasText: 'Mouvement' }).click();
  await win.locator('.modal .qty-wrap input').fill('6');
  check('Réapprovisionnement trop grand : matière première insuffisante signalée', (await win.locator('.cat-effect').innerText()).includes('insuffisant'));
  await win.locator('.modal .qty-wrap input').fill('2');
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '44-mouvement-categories.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  check('Réapprovisionnement de 2 articles : lait 550 → 350 ml', (await milk()) === 350);
  await win.locator('.seg button', { hasText: 'Matières premières' }).click();
  await win.waitForTimeout(600);
  check('Écran Stocks : matière première à jour aussitôt', /350\s*ml/.test(await win.locator('.table tbody tr', { hasText: 'Lait' }).innerText()));
  await win.locator('.table tbody tr', { hasText: 'Lait' }).click();
  await win.waitForTimeout(600);
  check('Mouvements de la matière première : le produit est nommé', (await win.locator('.panel-side').innerText()).includes('Utilisé par un produit') && (await win.locator('.panel-side').innerText()).includes('Café à la rose'));
  await win.screenshot({ path: join(shots, '45-stock-categorie-utilisee.png') });
  await win.evaluate((id) => window.jarmonie.api.request('POST', '/stock/adjustments', { productId: id, mode: 'set', value: 10, reason: 'inventaire' }), rosePid);
  check('Inventaire de 12 à 10 : le lait revient', (await milk()) === 550);
  await win.evaluate(async ([id, lait, rose]) => window.jarmonie.api.request('PUT', `/products/${id}`, { sku: 'CAFE-ROSE', name: 'Café à la rose', price: 6000, drawOnStock: false, lowStockThreshold: 5, categories: [{ categoryId: lait, quantity: 100 }, { categoryId: rose, quantity: 30 }] }), [rosePid, (await category('Lait')).id, rose.id]);
  check('« À chaque vente » : tout le lait prélevé est rendu', (await milk()) === 1550, `${await milk()} ml`);

  // Stocks : mis à jour sans rien toucher quand un autre poste vend ; alertes produit ET catégorie.
  const post = (url, body) => win.evaluate(([u, b]) => window.jarmonie.api.request('POST', u, b), [url, body]);
  await post('/stock/adjustments', { categoryId: rose.id, mode: 'set', value: 700, reason: 'inventaire' });
  await nav('Stocks');
  await win.locator('.seg button', { hasText: 'Matières premières' }).click();
  const row = win.locator('.table tbody tr', { hasText: 'Eaux florales' });
  await win.waitForFunction(() => [...document.querySelectorAll('.table tbody tr')].some((r) => r.innerText.includes('Eaux florales') && /700\s*ml/.test(r.innerText)), null, { timeout: 15000 });
  await row.click();
  await win.waitForTimeout(600);
  await win.evaluate(() => { for (const t of document.querySelectorAll('.toast')) t.click(); });
  const roseProduct = (await api('/products?q=CAFE-ROSE')).products[0];
  const far = await post('/sales', { idempotencyKey: crypto.randomUUID(), lines: [{ productId: roseProduct.id, quantity: 6 }], discount: { type: 'none' }, payment: { method: 'carte' }, expectedTotal: 36000 });
  const t0 = Date.now();
  const live = await win.waitForFunction(() => [...document.querySelectorAll('.table tbody tr')].some((r) => r.innerText.includes('Eaux florales') && /520\s*ml/.test(r.innerText)), null, { timeout: 15000 }).then(() => true, () => false);
  check('Écran Stocks ouvert : la matière première baisse toute seule après une vente faite ailleurs', far.ok && live, `700 → 520 ml en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await win.waitForTimeout(700);
  check('Mouvements affichés tout seuls', (await win.locator('.panel-side').innerText()).replace(/\s/g, ' ').includes('180 ml'));
  const alerts = (await win.locator('.toast').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
  check('Notifications : stock bas du produit et de la matière première', alerts.includes('Stock bas : Café à la rose') && alerts.includes('Stock bas : matière première Eaux florales'), alerts);
  await win.screenshot({ path: join(shots, '42-stocks-en-direct.png') });
  await post('/stock/adjustments', { categoryId: rose.id, mode: 'set', value: 20, reason: 'inventaire' });
  const poor = await win.waitForSelector('.toast:has-text("pas assez pour un article")', { timeout: 15000 }).then((t) => t.innerText(), () => '');
  check('Notification : il reste 20 ml, pas assez pour un article de 30 ml', poor.includes('Eaux florales'), poor);
  await win.locator('.seg button', { hasText: 'Produits' }).click();
  check('Produit : 10 → 4 dans Stocks', /\b4\b/.test(await win.locator('.table tbody tr', { hasText: 'Café à la rose' }).innerText().catch(() => '')) || (await api('/products?q=CAFE-ROSE')).products[0].stock === 4);

  // Catégories : recherche et filtres.
  await nav('Matières premières');
  const cards = async () => (await win.locator('article.cat-card .name').allInnerTexts()).join(', ');
  await win.fill('input[aria-label="Rechercher une matière première"]', 'cereales');
  check('Matières premières : recherche sans accents ni majuscules', (await cards()) === 'Céréales & Granola', await cards());
  await win.fill('input[aria-label="Rechercher une matière première"]', 'zzz');
  check('Matières premières : aucun résultat, retour proposé', (await win.locator('button', { hasText: 'Tout afficher' }).count()) === 1);
  await win.locator('button', { hasText: 'Tout afficher' }).click();
  await win.locator('.seg button', { hasText: 'Rupture' }).click();
  await win.waitForTimeout(300);
  check('Matières premières : filtre Rupture', (await cards()) === 'Eaux florales', await cards());
  await win.locator('.seg button', { hasText: 'Toutes' }).click();
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '43-categories-recherche.png') });

  // Personnel : fiche, pointage, récapitulatif.
  await win.evaluate((b) => window.jarmonie.api.request('POST', '/users', b), { username: 'sami', displayName: 'Sami Trabelsi', role: 'caissier', password: 'Sami-2026' });
  await nav('Personnel');
  await win.locator('button', { hasText: 'Nouvel employé' }).click();
  await win.waitForSelector('.account-list [role=option]');
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '41-employe-comptes.png') });
  const offered = (await win.locator('.account-list [role=option]').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
  check('Nouvel employé : liste des comptes créés par l’administrateur, caissiers d’abord', offered.indexOf('Sami Trabelsi') >= 0 && offered.indexOf('Sami Trabelsi') < offered.indexOf('Patron Test'), offered);
  await win.fill('.modal input[name=name]', 'sam');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('Enter');
  check('Recherche puis Entrée : compte choisi, poste proposé, fenêtre toujours ouverte', (await win.inputValue('.modal input[name=name]')) === 'Sami Trabelsi' && (await win.inputValue('.modal input[name=position]')) === 'Caissier' && (await win.locator('.account-picker').innerText()).includes('Relié au compte'));
  await win.fill('.modal input[name=position]', 'Barista');
  await win.fill('.modal input[aria-label="Salaire en TND"]', '6');
  await win.fill('.modal input[name=pin]', '4821');
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '33-employe.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.locator('.team-card', { hasText: 'Sami' }).locator('button', { hasText: 'arrivée' }).click();
  await win.waitForSelector('.team-card[data-in]');
  check('Personnel : employé créé, arrivée pointée par le responsable', true);
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '34-pointage.png') });
  await win.locator('.seg button', { hasText: 'Pointages' }).click();
  await win.locator('button', { hasText: 'Ajouter un pointage' }).click();
  await win.fill('.modal input[name=from]', '2026-01-05T08:00');
  await win.fill('.modal input[name=to]', '2026-01-05T16:30');
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const jan = (await api('/hr/month?month=2026-01')).rows[0];
  check('Pointage ajouté à la main : 08:00 → 16:30 = 7 h 30 (pause de midi non comptée), salaire estimé', jan.minutes === 450 && jan.estimate === 45000 && (await api('/hr/entries?month=2026-01')).entries[0].clockIn === '2026-01-05T07:00:00.000Z', `${jan.minutes} min · ${jan.estimate}`);
  await win.locator('.seg button', { hasText: 'Heures du mois' }).click();
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '35-heures-mois.png') });
  check('Barre de navigation sans défilement avec Personnel', await win.evaluate(() => { const n = document.querySelector('.nav'); return n.scrollHeight <= n.clientHeight + 1; }));

  // Paie : salaire au mois, semaine de 50 h, congé travaillé, prime, avance, journées sans pointage corrigées.
  const req = (method, path, body) => win.evaluate(([m, p, b]) => window.jarmonie.api.request(m, p, b), [method, path, body]);
  const sami = (await api('/hr/employees')).employees.find((e) => e.name === 'Sami Trabelsi');
  await req('PUT', `/hr/employees/${sami.id}`, { name: sami.name, position: 'Barista', payType: 'mois', payRate: 1_200_000 });
  const nov = (d) => `2026-11-${String(d).padStart(2, '0')}`;
  // `h` heures de travail depuis 08:00 : au-delà de 5 h, la pause 13 h → 14 h est passée (non comptée).
  const shift = (d, h) => ({ employeeId: sami.id, clockIn: `${nov(d)}T08:00:00+01:00`, clockOut: new Date(Date.parse(`${nov(d)}T08:00:00+01:00`) + (h > 5 ? h + 1 : h) * 3600_000).toISOString() });
  for (const [d, h] of [[2, 8], [3, 8], [4, 8], [5, 8], [6, 8], [7, 10], [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8]]) await req('POST', '/hr/entries', shift(d, h));
  await req('POST', '/hr/leaves', { employeeId: sami.id, kind: 'conge', fromDay: nov(11), toDay: nov(11), note: 'Congé posé' });
  const paySum = async () => (await api(`/hr/pay/employees/${sami.id}?month=2026-11`)).summary;
  await win.locator('.seg button', { hasText: 'Paie' }).click();
  for (let i = 0; i < 24 && (await win.locator('.month-nav strong').innerText()).toLowerCase() !== 'novembre 2026'; i++) await win.locator('button[aria-label="Mois précédent"]').click();
  const card = win.locator('.pay-person[aria-label="Fiche de Sami Trabelsi"]');
  await card.waitFor();
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '70-paie-mois.png') });
  check('Paie : liste simple, montant à payer et points à vérifier', /À payer/.test(await card.innerText()) && /à vérifier/.test(await card.innerText()));
  await card.click();
  await win.waitForSelector('.pay-hero');
  const head = await win.locator('.page-head .sub').innerText();
  check('Fiche : salaire du mois et prix d’une heure (1 200 / 4) / 8', /1\s?200,000 TND/.test(head) && head.includes('37,500 TND'), head);
  check('Horaires normaux affichés : 08:00 → 13:00, pause, 14:00 → 17:00 = 8 h', (await win.locator('.page-body').innerText()).includes('08:00 → 13:00, pause, 14:00 → 17:00'));
  let ps = await paySum();
  check('50 h dans la semaine : 2 h supplémentaires, prix à fixer signalé', ps.minutes.overtime === 120 && ps.lines.find((l) => l.key === 'hs')?.amount === null && (await win.locator('.pay-top .notice.warning').innerText()).includes('pas encore fixé'), JSON.stringify(ps.minutes));
  check('Congé travaillé : 8 h × 37,500 × 0,5 = 150,000', ps.lines.find((l) => l.key === 'conge')?.amount === 150_000);
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '71-paie-recapitulatif.png') });

  await win.locator('.pay-top button', { hasText: 'Ajouter une prime' }).click();
  await win.fill('.modal input[aria-label="Montant en TND"]', '100');
  await win.locator('.modal .chip', { hasText: 'Objectif atteint' }).click();
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.locator('.pay-top button', { hasText: 'Donner une avance' }).click();
  await win.fill('.modal input[aria-label="Montant en TND"]', '200');
  await win.fill('.modal input[name=day]', nov(15));
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '72-avance.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  ps = await paySum();
  check('Prime ajoutée et avance déduite une seule fois', ps.bonuses === 100_000 && ps.advances === 200_000 && ps.balance === 1_200_000 + 150_000 + 100_000 - 200_000, `${ps.balance}`);
  check('Montant à payer affiché en grand', (await win.locator('.pay-hero-v').innerText()).replace(/\s/g, '').startsWith('1250,000'));

  const tue = win.locator('.pay-day', { hasText: 'mardi 24 novembre' });
  check('Jour prévu sans pointage : « Pas de pointage »', (await tue.innerText()).includes('Pas de pointage'));
  await tue.locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal .pay-method', { hasText: 'Absent' }).click();
  await win.locator('.modal .chip', { hasText: 'Absence non justifiée' }).click();
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '73-correction-journee.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForSelector('.pay-day:has-text("mardi 24 novembre") .badge.out');
  // Pointage oublié : « Présent » remplit la journée normale, la pause n'est pas comptée.
  await win.locator('.pay-day', { hasText: 'mercredi 25 novembre' }).locator('button', { hasText: 'Modifier' }).click();
  await win.locator('.modal .pay-method', { hasText: 'Présent' }).click();
  check('Présent : journée normale proposée, total 8 h (pause retirée)', (await win.inputValue('.modal input[name=from-0]')) === '08:00' && (await win.inputValue('.modal input[name=to-0]')) === '17:00' && (await win.locator('.modal .pay-big').innerText()).includes('8 h'));
  await win.locator('.modal .chip', { hasText: 'Oubli de pointage' }).click();
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  const plan = await api(`/hr/plan?employeeId=${sami.id}&month=2026-11`);
  check('Pointage oublié ajouté : 08:00 → 17:00 compte 8 h', plan.weeks.flatMap((w) => w.days).find((d) => d.day === nov(25))?.minutes === 480);
  const wed = await win.locator('.pay-day', { hasText: 'mercredi 11 novembre' }).innerText();
  check('Congé travaillé : « Présent » et « pendant un congé »', /Présent/.test(wed) && /pendant un congé/.test(wed), wed.replace(/\s+/g, ' '));
  ps = await paySum();
  check('Absence enregistrée : une journée retirée (1 200 ÷ 4 ÷ 6 = 50,000)', ps.absenceDays === 1 && ps.deduction.amount === 50_000 && ps.pending.some((p) => p.includes('− 50,000 TND')) && ps.balance === 1_200_000 + 150_000 + 100_000 - 200_000 - 50_000, `${ps.balance}`);
  const lv = (await api('/hr/leaves')).leaves.filter((l) => l.employeeId === sami.id);
  check('Absent dans la fiche de paie : aussi inscrit dans l’onglet Congés', lv.some((l) => l.kind === 'absence' && l.fromDay === nov(24) && l.toDay === nov(24)), JSON.stringify(lv));
  await win.screenshot({ path: join(shots, '74-planning.png') });

  await win.locator('.pay-op', { hasText: 'Avance' }).locator('button', { hasText: 'Modifier' }).click();
  await win.fill('.modal input[aria-label="Montant en TND"]', '150');
  await win.locator('.modal .chip', { hasText: 'Mauvais montant' }).click();
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForSelector('.pay-op.voided');
  ps = await paySum();
  check('Avance modifiée : l’ancienne reste visible barrée, une seule déduite', ps.advances === 150_000 && (await win.locator('.pay-op').count()) === 3);
  await win.locator('.pay-op.voided').scrollIntoViewIfNeeded();
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '75-primes-avances.png') });

  await win.locator('.pay-top .notice button', { hasText: 'Ouvrir les réglages' }).click();
  check('Réglages : horaires 08:00 / 13:00 / 14:00 / 17:00', (await win.inputValue('.modal input[name=start]')) === '08:00' && (await win.inputValue('.modal input[name=breakStart]')) === '13:00' && (await win.inputValue('.modal input[name=breakEnd]')) === '14:00' && (await win.inputValue('.modal input[name=end]')) === '17:00');
  await win.fill('.modal input[name=overtimeCoef]', '1,25');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '76-parametres-paie.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  ps = await paySum();
  check('Heures supplémentaires × 1,25 : 2 h × 37,500 × 1,25 = 93,750 ajoutés', ps.lines.find((l) => l.key === 'hs')?.amount === 93_750 && ps.balance === 1_200_000 + 150_000 + 93_750 + 100_000 - 150_000 - 50_000, `${ps.balance}`);
  await win.locator('.page-body').evaluate((el) => el.scrollTo(0, 0));
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(shots, '77-paie-recapitulatif-complet.png') });
  // Salaire payé : on le marque, il apparaît partout comme payé.
  await win.locator('.pay-top button', { hasText: 'Marquer le salaire comme payé' }).click();
  check('Payer : montant calculé proposé', (await win.inputValue('.modal input[aria-label="Montant payé en TND"]')).replace(/\s/g, '') === '1343,750');
  await win.locator('.modal .pay-method', { hasText: 'Espèces' }).click();
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '79-salaire-paye.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForSelector('.pay-paid-card');
  ps = await paySum();
  check('Salaire de novembre marqué payé (1 343,750 TND, espèces)', ps.paid?.amount === 1_343_750 && ps.paid?.method === 'especes' && (await win.locator('.pay-paid-card').innerText()).includes('payé'));
  await win.locator('.pay-top button', { hasText: 'Ajouter une prime' }).click();
  check('Prime sur un mois déjà payé : avertissement', (await win.locator('.modal .notice.warning').innerText()).includes('déjà payé'));
  await win.locator('.modal-foot .btn', { hasText: 'Annuler' }).click();
  await win.locator('.pay-details summary', { hasText: 'Historique des modifications' }).click();
  const hist = win.locator('.pay-details tr', { hasText: 'État du jour changé' });
  await hist.scrollIntoViewIfNeeded();
  await win.screenshot({ path: join(shots, '78-historique-corrections.png') });
  check('Historique : modification tracée avec motif et auteur', (await hist.innerText()).includes('Absence non justifiée'));
  await win.locator('.page-head button', { hasText: 'Retour' }).click();
  await card.waitFor();
  check('Liste de paie : « Payé le … » sur la carte de l’employé', (await card.innerText()).includes('Payé le'));
  await win.screenshot({ path: join(shots, '80-paie-liste-payee.png') });
  // Mon salaire : compte sans fiche employé → message clair.
  await win.locator('.nav-user').click();
  await win.locator('.menu-link', { hasText: 'Mon salaire' }).click();
  await win.waitForSelector('.modal:has-text("pas relié à une fiche employé")');
  check('Mon salaire : compte non relié, message clair', true);
  await win.locator('.modal-foot .btn', { hasText: 'Fermer' }).click();
  await win.waitForSelector('.modal', { state: 'detached' });
  await win.waitForSelector('.seg button:has-text("Aujourd’hui")');

  // Modifier un produit existant : catégories et quantités retrouvées.
  await nav('Produits');
  await win.fill('.toolbar .search input', 'CAFE-200');
  await win.locator('.admin-card', { hasText: 'Café crème' }).locator('button', { hasText: 'Modifier' }).click();
  check('Fiche rouverte : matières premières et quantités retrouvées', (await win.locator(`input[aria-label="Consommé de ${catName}"]`).inputValue()) === '200' && (await win.locator('input[aria-label="Consommé de Lait"]').inputValue()) === '150');
  await win.locator('.modal-foot .btn', { hasText: 'Annuler' }).click();

  // Autorisations : compte limité au stock.
  await nav('Utilisateurs');
  await win.locator('button', { hasText: 'Nouvel utilisateur' }).click();
  await win.locator('.modal input.input').nth(0).fill('Aide Stock');
  await win.locator('.modal input.input').nth(1).fill('aide');
  await win.fill('.modal input[type=password]', 'Aide-2026');
  const grant = (label) => win.locator('.grants label', { has: win.locator('b', { hasText: label }) }).locator('input');
  await grant('Historique des ventes').click(); // retire aussi Vendre et Faire une remise
  await grant('Gérer la caisse').click();
  await grant('Modifier les stocks').click();
  check('Autorisations : retirer « Historique » retire ce qui en dépend', !(await grant('Vendre').isChecked()) && !(await grant('Faire une remise').isChecked()));
  await win.waitForTimeout(250);
  await win.screenshot({ path: join(shots, '36-autorisations.png') });
  await win.locator('.modal-foot .btn-primary').click();
  await win.waitForSelector('.users-table tr:has-text("aide")');
  await win.locator('.nav-user').click();
  await win.locator('button', { hasText: 'Se déconnecter' }).click();
  await win.waitForSelector('text=Ouverture de session');
  await win.fill('input[autocomplete=username]', 'aide');
  await win.fill('input[type=password]', 'Aide-2026');
  await win.keyboard.press('Enter');
  await win.waitForSelector('.nav-item');
  await win.waitForTimeout(700);
  const seen = (await win.locator('.nav-item').allInnerTexts()).map((x) => x.trim()).join(', ');
  check('Compte limité : seulement Stocks et Pointage', seen === 'Stocks, Pointage', seen);
  check('Compte limité : peut modifier le stock, pas vendre', (await win.locator('button', { hasText: 'Mouvement' }).count()) > 0
    && (await win.evaluate(() => window.jarmonie.api.request('GET', '/sales'))).status === 403);
  await nav('Pointage');
  await win.locator('.team-card', { hasText: 'Sami' }).locator('button', { hasText: 'départ' }).click();
  await win.locator('.modal input[type=password]').fill('1111');
  await win.keyboard.press('Enter');
  await win.waitForSelector('.modal .notice.danger');
  await win.locator('.modal input[type=password]').fill('4821');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(shots, '37-code-pointage.png') });
  await win.keyboard.press('Enter');
  await win.waitForSelector('.team-card:not([data-in])');
  check('Pointage avec code : code faux refusé, bon code accepté', true);

  check('Aucune tentative de connexion à Internet', readFileSync(netLog, 'utf8') === '', readFileSync(netLog, 'utf8').trim());
  const blocked = await app.evaluate(() => fetch('https://example.com').then(() => false, () => true));
  check('Contrôle du test : Internet est bien coupé', blocked && readFileSync(netLog, 'utf8').includes('example.com'));
} catch (e) {
  failed++;
  console.error('✘ Interrompu :', e.message);
  await win?.screenshot({ path: join(tmp, '..', 'jm-local-echec.png') }).catch(() => undefined);
} finally {
  if (app) expected.add(app.process());
  await app?.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(`\n${total - failed}/${total} vérifications réussies — ${target}`);
process.exit(failed ? 1 : 0);
