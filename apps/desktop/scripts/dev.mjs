// Lancement en développement : serveur Vite + build esbuild du main/preload + Electron.
import { createServer } from 'vite';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls.local[0];

await build({
  entryPoints: ['electron/main.ts', 'electron/preload.ts'],
  bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'],
  outdir: 'dist-electron', loader: { '.png': 'dataurl' },
  define: { __DEFAULT_API_URL__: JSON.stringify(process.env.JARMONIE_API_URL ?? 'http://localhost:8080'), __LOCAL_MODE__: 'false' },
});

const electron = require('electron');
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, VITE_DEV_SERVER_URL: url } });
child.on('exit', async (code) => { await server.close(); process.exit(code ?? 0); });
