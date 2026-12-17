import type { Sale, ShopSettings } from '@jarmonie/shared';
import { TICKET_CSS, ticketBody } from '../lib/ticket';
import { LOGOTYPE_URL } from './Brand';

/** Aperçu fidèle du ticket 80 mm. Le contenu est entièrement échappé par ticketBody(). */
export function TicketPreview({ sale, shop, reprint, logo = true }: { sale: Sale; shop: ShopSettings; reprint?: boolean; logo?: boolean }) {
  return (
    <div className="ticket-preview" aria-label={`Aperçu du ticket ${sale.ticketNumber}`}>
      <style>{TICKET_CSS}</style>
      <div dangerouslySetInnerHTML={{ __html: ticketBody(sale, shop, { reprint, logoSrc: logo ? LOGOTYPE_URL : undefined }) }} />
    </div>
  );
}
