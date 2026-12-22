import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createPool } from '../src/db.js';
import { requireEnv } from '../src/config.js';
import { createBackup, readBackup } from '../src/local/backup.js';
import { importBackup } from '../src/local/import.js';
import { storageFromEnv } from '../src/photos.js';

/**
 * Met en ligne les données d'un poste autonome (menu de session → Sauvegarde → fichier .jmsauv).
 *   npm run db:import -- C:\chemin\JarMonie-2026-12-17.jmsauv             aperçu, rien n'est modifié
 *   npm run db:import -- C:\chemin\JarMonie-2026-12-17.jmsauv --remplacer  remplace toutes les données en ligne
 * Les données en ligne actuelles sont d'abord enregistrées dans backups/ (même format : réimportables).
 */
const { values, positionals } = parseArgs({ allowPositionals: true, options: { remplacer: { type: 'boolean', default: false } } });
if (positionals.length !== 1) {
  console.error('Indiquez le fichier de sauvegarde : npm run db:import -- fichier.jmsauv');
  process.exit(1);
}
// npm lance le script depuis apps/api : un chemin relatif part du dossier où la commande a été tapée.
const backup = readBackup(readFileSync(resolve(process.env.INIT_CWD ?? '.', positionals[0]!)));
const pool = createPool({ connectionString: requireEnv('DATABASE_URL'), schema: process.env.DATABASE_SCHEMA || undefined, max: 2 });
try {
  const shown = { users: 'Comptes', categories: 'Matières premières', products: 'Produits', sales: 'Ventes', stock_movements: 'Mouvements de stock', employees: 'Employés' };
  console.log(`Sauvegarde du ${new Date(backup.createdAt).toLocaleString('fr-FR')}\n`);
  for (const [t, label] of Object.entries(shown)) {
    const { rows: [r] } = await pool.query(`SELECT count(*)::int AS n FROM ${t}`);
    console.log(`${label.padEnd(22)} en ligne : ${String(r.n).padStart(5)}   fichier : ${String(backup.tables[t]!.length).padStart(5)}`);
  }
  if (!values.remplacer) console.log('\nAperçu seulement : rien n’a été modifié. Ajoutez --remplacer pour remplacer les données en ligne.');
  else {
    const dir = process.env.JARMONIE_BACKUP_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '../../../backups');
    mkdirSync(dir, { recursive: true });
    const before = join(dir, `neon-avant-import-${new Date().toISOString().replace(/[:.]/g, '-')}.jmsauv`);
    writeFileSync(before, await createBackup(pool, '', false));
    readBackup(readFileSync(before));
    console.log(`\n✔ Données en ligne actuelles enregistrées : ${before}`);
    const r = await importBackup(pool, backup, storageFromEnv());
    console.log(`✔ Données du poste en ligne (${r.photos} photo(s) envoyée(s)${r.photosSkipped ? `, ${r.photosSkipped} non reprise(s)` : ''}). Connectez-vous avec les comptes du poste.`);
  }
} finally {
  await pool.end();
}
