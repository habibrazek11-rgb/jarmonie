import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

type Kind = 'info' | 'success' | 'warning' | 'error';
interface Toast { id: number; kind: Kind; text: string }

const Ctx = createContext<(kind: Kind, text: string, ms?: number) => void>(() => undefined);
const ICONS: Record<Kind, IconName> = { info: 'info', success: 'check', warning: 'alert', error: 'alert' };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Kind, text: string, ms = kind === 'error' ? 6000 : 3500) => {
    const id = Date.now() + Math.random();
    setItems((t) => [...t.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((t) => t.filter((x) => x.id !== id)), ms);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} title="Toucher pour fermer" onClick={() => setItems((list) => list.filter((x) => x.id !== t.id))}>
            <Icon name={ICONS[t.kind]} size={18} />
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
