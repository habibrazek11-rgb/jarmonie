import { Icon } from './Icon';

/** Numéros de page compacts : 1 … 4 5 6 … 12 */
function pageList(page: number, pages: number): (number | '…')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | '…')[] = [1];
  const lo = Math.max(2, page - 1);
  const hi = Math.min(pages - 1, page + 1);
  if (lo > 2) out.push('…');
  for (let p = lo; p <= hi; p++) out.push(p);
  if (hi < pages - 1) out.push('…');
  out.push(pages);
  return out;
}

export function Pager({ page, pages, total, pageSize, onChange, label = 'produits' }: {
  page: number; pages: number; total: number; pageSize: number; onChange: (p: number) => void; label?: string;
}) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className="pager" aria-label="Pagination">
      <span className="pager-info num">{from}–{to} sur {total} {label}</span>
      <div className="pager-pages">
        <button className="pager-btn" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="Page précédente" title="Page précédente">
          <Icon name="arrowLeft" size={16} />
        </button>
        {pageList(page, pages).map((p, i) =>
          p === '…'
            ? <span key={`e${i}`} className="pager-gap">…</span>
            : <button key={p} className="pager-btn num" aria-current={p === page ? 'page' : undefined} onClick={() => onChange(p)} aria-label={`Page ${p}`}>{p}</button>,
        )}
        <button className="pager-btn" disabled={page >= pages} onClick={() => onChange(page + 1)} aria-label="Page suivante" title="Page suivante">
          <Icon name="arrowRight" size={16} />
        </button>
      </div>
    </nav>
  );
}
