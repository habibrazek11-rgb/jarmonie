import type { StockMovement } from '@jarmonie/shared';

const REASONS: Record<StockMovement['reason'], string> = {
  vente: 'Vente', reapprovisionnement: 'Réapprovisionnement', ajustement: 'Ajustement', inventaire: 'Inventaire', fabrication: 'Utilisé par un produit', retour: 'Retour client',
};
export const moveLabel = (m: StockMovement) => (m.reason === 'fabrication' && m.delta > 0 ? 'Rendu par un produit' : REASONS[m.reason]);
