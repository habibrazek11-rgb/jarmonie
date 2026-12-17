// Renomme l'installateur NSIS en livrable attendu : release/windows/Setup.exe (et retire les fichiers intermédiaires).
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const { version } = JSON.parse(readFileSync(new URL('../apps/desktop/package.json', import.meta.url)));
const dir = new URL('../release/windows/', import.meta.url);
const src = new URL(`JarMonieCaisse-${version}-x64.exe`, dir);
const dst = new URL('Setup.exe', dir);
if (!existsSync(src)) {
  console.error('Installateur introuvable : lancez d’abord le build electron-builder.');
  process.exit(1);
}
rmSync(dst, { force: true });
renameSync(src, dst);
for (const f of [`JarMonieCaisse-${version}-x64.exe.blockmap`, 'builder-debug.yml', 'builder-effective-config.yaml']) {
  rmSync(new URL(f, dir), { force: true });
}
const size = statSync(dst).size;
if (size < 20 * 1024 * 1024) {
  console.error(`Setup.exe anormalement petit (${size} octets) : build NSIS incomplet.`);
  process.exit(1);
}
const sha = createHash('sha256').update(readFileSync(dst)).digest('hex');
const apiUrl = readFileSync(new URL('../apps/desktop/dist-electron/api-url.txt', import.meta.url), 'utf8');
writeFileSync(new URL('Setup.json', dir), JSON.stringify({ version, sha256: sha, apiUrl }, null, 2));
console.log(`✔ release/windows/Setup.exe — ${(size / 1024 / 1024).toFixed(1)} Mo — SHA-256 ${sha}`);
