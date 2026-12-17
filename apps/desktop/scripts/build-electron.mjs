// Build du processus principal et du preload.
//   --local : version autonome (livrée au client) : base PostgreSQL embarquée, API et catalogue dans l'application.
//   sinon   : version reliée à une API ; JARMONIE_API_URL (facultatif) préremplit l'adresse du serveur.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const local = process.argv.includes('--local');
const apiUrl = local ? '' : process.env.JARMONIE_API_URL ?? JSON.parse(readFileSync('package.json', 'utf8')).serverUrl ?? '';
if (apiUrl && !apiUrl.startsWith('https://')) {
  console.error('JARMONIE_API_URL doit commencer par https:// pour une version distribuée.');
  process.exit(1);
}
rmSync('dist-electron', { recursive: true, force: true });
await build({
  entryPoints: ['electron/main.ts', 'electron/preload.ts'],
  bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron', 'pg-native'],
  outdir: 'dist-electron', loader: { '.png': 'dataurl' }, minify: true,
  define: { __DEFAULT_API_URL__: JSON.stringify(apiUrl), __LOCAL_MODE__: String(local) },
});
if (local) {
  const dist = dirname(createRequire(import.meta.url).resolve('@electric-sql/pglite'));
  mkdirSync('dist-electron/pglite', { recursive: true });
  for (const f of ['index.cjs', 'pglite.wasm', 'pglite.data', 'initdb.wasm']) cpSync(join(dist, f), join('dist-electron/pglite', f));
  cpSync('../api/migrations', 'dist-electron/migrations', { recursive: true });
  if (!existsSync('build/catalogue/catalogue.json')) {
    console.error('Catalogue absent : lancez d’abord « npm run catalog:export » (Internet requis une seule fois).');
    process.exit(1);
  }
  cpSync('build/catalogue', 'dist-electron/catalogue', { recursive: true });
}
// Adresse intégrée, reprise dans release/windows/Setup.json (contrôlée avant publication).
writeFileSync('dist-electron/api-url.txt', apiUrl);
console.log(`✔ Electron compilé — ${local ? 'version autonome, sans Internet' : `version reliée à une API${apiUrl ? ` (${apiUrl})` : ''}`}`);
