import { app, BrowserWindow, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ShopSettings } from '@jarmonie/shared';
import { reportCsv, reportHtml, type ReportDoc, type ReportFormat } from '../src/lib/report';
import logoDataUrl from '../../../assets/brand/jarmonie-logotype.png';

type ExportResult = { ok: true; message: string } | { ok: false; canceled?: boolean; error: string };

async function toPdf(html: string, landscape: boolean): Promise<Buffer> {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  // Fichier temporaire : une adresse data: est limitée en taille, un long historique ne passerait pas.
  const tmp = join(app.getPath('temp'), `jarmonie-${randomUUID()}.html`);
  try {
    await writeFile(tmp, html, 'utf8');
    await w.loadFile(tmp);
    return await w.webContents.printToPDF({
      pageSize: 'A4', landscape, printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: '<div style="width:100%;padding:0 12mm;font:7.5pt Segoe UI,Arial;color:#555848;text-align:right">Page <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      margins: { top: 0.45, bottom: 0.6, left: 0.45, right: 0.45 },
    });
  } finally {
    w.destroy();
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

/** Enregistre les données d'un écran à l'endroit choisi par l'utilisateur. */
export async function exportReport(win: BrowserWindow, doc: ReportDoc, format: ReportFormat, shop: ShopSettings, madeBy: string): Promise<ExportResult> {
  try {
    if (format !== 'pdf' && format !== 'csv') throw new Error('Format inconnu.');
    const now = new Date();
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis' }).format(now);
    const name = `JarMonie-${String(doc.file).replace(/[^a-zA-Z0-9-]/g, '')}-${day}.${format}`;
    const r = await dialog.showSaveDialog(win, {
      title: `Enregistrer : ${doc.title}`, defaultPath: join(app.getPath('downloads'), name),
      filters: [format === 'pdf' ? { name: 'Document PDF', extensions: ['pdf'] } : { name: 'Tableau CSV (Excel)', extensions: ['csv'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true, error: '' };
    const madeAt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Tunis', dateStyle: 'long', timeStyle: 'short' }).format(now);
    const bytes = format === 'csv' ? Buffer.from(reportCsv(doc), 'utf8') : await toPdf(reportHtml(doc, shop, { logoSrc: logoDataUrl, madeAt, madeBy }), !!doc.landscape);
    await writeFile(r.filePath, bytes);
    const folder = dirname(r.filePath) === app.getPath('downloads') ? 'Téléchargements' : dirname(r.filePath);
    return { ok: true, message: `« ${basename(r.filePath)} » enregistré dans ${folder}.` };
  } catch (e) {
    console.error('[téléchargement]', e);
    const code = (e as NodeJS.ErrnoException).code;
    return {
      ok: false,
      error: code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ? 'Fichier non enregistré : s’il est déjà ouvert (Excel, lecteur PDF), fermez-le puis réessayez, ou choisissez un autre dossier.'
        : code === 'ENOSPC' ? 'Fichier non enregistré : le disque est plein.' : 'Le fichier n’a pas pu être créé. Réessayez.',
    };
  }
}
