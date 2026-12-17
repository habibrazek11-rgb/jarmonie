import { useState } from 'react';
import type { Sale } from '@jarmonie/shared';
import { useSession } from '../session';
import { useToast } from '../components/Toasts';

export function usePrint() {
  const { settings } = useSession();
  const toast = useToast();
  const [printing, setPrinting] = useState(false);
  const print = async (sale: Sale, reprint = false) => {
    setPrinting(true);
    try {
      const r = await window.jarmonie.printer.printTicket(sale, settings, reprint);
      if (r.ok) toast('success', `Ticket ${sale.ticketNumber} envoyé à l’imprimante.`);
      else toast(r.error === 'Impression annulée.' ? 'info' : 'error', r.error ?? 'Impression impossible.');
      return r.ok;
    } finally {
      setPrinting(false);
    }
  };
  return { print, printing };
}
