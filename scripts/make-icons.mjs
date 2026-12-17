// Génère l'icône Windows (.ico multi-tailles) et les PNG à partir de l'emblème de l'application.
import sharp from 'sharp';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const svg = await readFile(new URL('assets/brand/jarmonie-mark.svg', root));
const out = new URL('apps/desktop/build/', root);
await mkdir(out, { recursive: true });

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const pngs = await Promise.all(sizes.map((s) => sharp(svg, { density: 384 }).resize(s, s).png().toBuffer()));

// Format ICO : en-tête + répertoire + images PNG embarquées (supporté depuis Windows Vista).
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
const dir = Buffer.alloc(16 * sizes.length);
let offset = 6 + dir.length;
sizes.forEach((s, i) => {
  const b = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, b); dir.writeUInt8(s >= 256 ? 0 : s, b + 1);
  dir.writeUInt8(0, b + 2); dir.writeUInt8(0, b + 3);
  dir.writeUInt16LE(1, b + 4); dir.writeUInt16LE(32, b + 6);
  dir.writeUInt32LE(pngs[i].length, b + 8); dir.writeUInt32LE(offset, b + 12);
  offset += pngs[i].length;
});
await writeFile(new URL('icon.ico', out), Buffer.concat([header, dir, ...pngs]));
await writeFile(new URL('icon.png', out), await sharp(svg, { density: 768 }).resize(512, 512).png().toBuffer());
await writeFile(new URL('assets/brand/jarmonie-bocal-256.png', root), pngs.at(-1));
console.log('✔ Icônes générées : apps/desktop/build/icon.ico, icon.png');
