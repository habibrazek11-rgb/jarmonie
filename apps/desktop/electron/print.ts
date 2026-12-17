import { BrowserWindow } from 'electron';
import type { CashReport, Sale, ShopSettings } from '@jarmonie/shared';
import { cashReportDocument, ticketDocument } from '../src/lib/ticket';
import logoDataUrl from '../../../assets/brand/jarmonie-logotype.png';

export async function listPrinters(win: BrowserWindow) {
  const printers = await win.webContents.getPrintersAsync();
  return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!(p as { isDefault?: boolean }).isDefault }));
}

interface PrintOptions { deviceName: string; silent: boolean }

/** Imprime un document HTML dans une fenêtre cachée, au format 80 mm et à la hauteur exacte du contenu. */
async function printHtml(html: string, opts: PrintOptions): Promise<{ ok: boolean; error?: string }> {
  const w = new BrowserWindow({
    show: false,
    width: 302, // ≈ 80 mm à 96 dpi
    height: 600,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
  });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await w.webContents.executeJavaScript('document.fonts ? document.fonts.ready.then(() => true) : true');
    const heightPx: number = await w.webContents.executeJavaScript('Math.ceil(document.body.scrollHeight)');
    const heightMicrons = Math.max(60_000, Math.ceil((heightPx * 25_400) / 96) + 5_000);
    return await new Promise((resolve) => {
      w.webContents.print(
        {
          silent: opts.silent && !!opts.deviceName,
          deviceName: opts.deviceName || undefined,
          printBackground: true,
          margins: { marginType: 'none' },
          pageSize: { width: 80_000, height: heightMicrons },
        },
        (success, failureReason) => resolve(success ? { ok: true } : { ok: false, error: failureReason === 'cancelled' ? 'Impression annulée.' : `Impression impossible : ${failureReason}` }),
      );
    });
  } finally {
    setTimeout(() => w.destroy(), 1000);
  }
}

export function printTicket(sale: Sale, shop: ShopSettings, opts: PrintOptions & { reprint: boolean; logo: boolean }) {
  return printHtml(ticketDocument(sale, shop, { reprint: opts.reprint, logoSrc: opts.logo ? logoDataUrl : undefined }), opts);
}

export function printCashReport(report: CashReport, shop: ShopSettings, opts: PrintOptions & { logo: boolean }) {
  return printHtml(cashReportDocument(report, shop, { logoSrc: opts.logo ? logoDataUrl : undefined }), opts);
}
