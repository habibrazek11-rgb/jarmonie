import { useMemo, useState } from 'react';
import { cleanFamily, type Product } from '@jarmonie/shared';
import { useSession } from '../session';
import { call, errorMessage } from '../lib/api';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { useToast } from './Toasts';

/** Familles présentes dans le catalogue, avec leur nombre de produits, par ordre alphabétique. */
export function familiesOf(products: Product[], activeOnly = false): { name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const p of products) if (p.family && (!activeOnly || p.active)) m.set(p.family, (m.get(p.family) ?? 0) + 1);
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Renommer une famille (ou la fusionner avec une autre) ou la retirer de ses produits. Une famille se crée depuis la fiche produit. */
export function FamiliesModal({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const families = useMemo(() => familiesOf(s.products), [s.products]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  /** Famille dont le retrait attend une confirmation. */
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState('');

  const run = async (from: string, to: string | null) => {
    setError('');
    setConfirm(null);
    setBusy(from);
    try {
      const r = await call<{ updated: number }>('POST', '/families/rename', { from, to });
      await s.reloadCatalog();
      setNames(({ [from]: _, ...rest }) => rest);
      const n = `${r.updated} produit${r.updated > 1 ? 's' : ''}`;
      toast('success', to ? `Famille « ${from} » renommée en « ${to} » (${n}).` : `Famille « ${from} » retirée de ${n}.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="Familles de produits" onClose={onClose} locked={!!busy} footer={<button className="btn" onClick={onClose}>Fermer</button>}>
      <p className="field-hint" style={{ margin: 0 }}>
        Une famille regroupe des produits (« Miel », « Épices »…) : en caisse, chercher « miel » affiche tous les produits de la famille Miel.
        Pour créer une famille, écrivez son nom dans le champ « Famille » d’un produit.
      </p>
      {!families.length ? <div className="empty">Aucune famille pour le moment.</div> : (
        <div className="family-list">
          {families.map((f) => {
            const value = names[f.name] ?? f.name;
            const next = cleanFamily(value);
            const changed = !!next && next !== f.name;
            const merge = changed && families.find((o) => o.name !== f.name && o.name.toLowerCase() === next!.toLowerCase());
            return (
              <div key={f.name}>
                <input className="input" value={value} maxLength={60} aria-label={`Nom de la famille ${f.name}`} disabled={!!busy}
                  onChange={(e) => setNames((x) => ({ ...x, [f.name]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && changed) void run(f.name, next); }} />
                <span className="muted num" style={{ minWidth: 86 }}>{f.count} produit{f.count > 1 ? 's' : ''}</span>
                <button className="btn btn-sm" disabled={!changed || !!busy} onClick={() => void run(f.name, next)} title={merge ? `Fusionner avec « ${merge.name} »` : 'Renommer'}>
                  <Icon name="check" size={16} />{merge ? 'Fusionner' : 'Renommer'}
                </button>
                {confirm === f.name
                  ? <button className="btn btn-sm btn-danger" disabled={!!busy} onClick={() => void run(f.name, null)} onBlur={() => setConfirm(null)} autoFocus>Retirer ?</button>
                  : <button className="btn btn-sm btn-icon btn-danger" disabled={!!busy} onClick={() => setConfirm(f.name)}
                      title="Retirer la famille de ses produits (les produits restent)" aria-label={`Retirer la famille ${f.name}`}><Icon name="trash" size={16} /></button>}
              </div>
            );
          })}
        </div>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
