import { useEffect, useRef } from 'react';
import { formatAmount, type Sale } from '@jarmonie/shared';
import { Modal } from '../components/Modal';
import { Icon } from '../components/Icon';
import { TicketPreview } from '../components/TicketPreview';
import { useSession } from '../session';
import { usePrint } from '../lib/usePrint';

export function ReceiptModal({ sale, recovered, onNewSale }: { sale: Sale; recovered?: boolean; onNewSale: () => void }) {
  const { settings, config, can, go } = useSession();
  const { print, printing } = usePrint();
  const newRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F8' || (e.ctrlKey && e.key.toLowerCase() === 'p')) { e.preventDefault(); void print(sale).then(() => newRef.current?.focus()); }
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.altKey) { e.preventDefault(); onNewSale(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <Modal title={`Vente ${sale.ticketNumber} enregistrée`} onClose={onNewSale} wide>
      <div className="receipt-layout">
        <div className="stack">
          <div className="notice success" role="status">
            <Icon name="check" />
            <div>
              <strong>{recovered ? 'Vente retrouvée et confirmée par le serveur.' : 'Paiement confirmé par le serveur.'}</strong>
              Stock mis à jour · {sale.payment.method === 'especes' ? 'Espèces' : 'Carte bancaire'}
            </div>
          </div>
          <div className="card card-pad stack" style={{ gap: 6 }}>
            <div className="spread"><span className="muted">Total encaissé</span><span className="money" style={{ fontSize: '1.6rem', fontWeight: 800 }}>{formatAmount(sale.total)} TND</span></div>
            {sale.payment.method === 'especes' && (
              <>
                <div className="spread"><span className="muted">Reçu</span><span className="money">{formatAmount(sale.payment.cashReceived ?? 0)}</span></div>
                <div className="spread" style={{ color: 'var(--jm-olive-dark)', fontWeight: 700 }}>
                  <span>Monnaie à rendre</span><span className="money" style={{ fontSize: '1.9rem', fontWeight: 800 }}>{formatAmount(sale.payment.change ?? 0)}</span>
                </div>
              </>
            )}
          </div>
          {sale.club && (
            <div className="card card-pad spread"><span className="row"><Icon name="heart" size={18} /><strong>{sale.club.firstName}</strong></span>
              <span className="num">+{sale.club.earned} points · solde {sale.club.points}</span></div>
          )}
          {!!sale.club?.reached.length && (
            <div className="notice reward-reached" role="alert"><Icon name="gift" size={24} />
              <div><strong>{sale.club.firstName} a gagné un cadeau !</strong>
                {can('club.manage') ? 'Client fidèle : choisissez son cadeau.' : 'Prévenez le responsable : il va choisir le cadeau.'}
                {can('club.manage') && <button className="btn btn-sm" onClick={() => { onNewSale(); go('club'); }}>Choisir le cadeau</button>}</div></div>
          )}
          <button className="btn btn-lg btn-block" disabled={printing} onClick={() => void print(sale).then(() => newRef.current?.focus())} data-autofocus>
            <Icon name="printer" />{printing ? 'Impression…' : 'Imprimer le ticket'}
          </button>
          <button ref={newRef} className="btn btn-primary btn-lg btn-block" onClick={onNewSale}>
            <Icon name="plus" />Nouvelle vente
          </button>
        </div>
        <TicketPreview sale={sale} shop={settings} logo={config.printLogo} />
      </div>
    </Modal>
  );
}
