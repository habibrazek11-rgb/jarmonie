import { useCallback, useEffect, useMemo, useState } from 'react';
import { CASHIER_DEFAULT, GRANTS, normalizeGrants, ROLE_LABELS, toggleGrant, type AuthSession, type Permission, type Role, type UserSummary } from '@jarmonie/shared';
import { useSession, useSync } from '../session';
import { useToast } from '../components/Toasts';
import { Icon } from '../components/Icon';
import { DownloadButton } from '../components/DownloadButton';
import { usersDoc } from '../lib/exports';
import { PasswordInput } from '../components/PasswordInput';
import { Modal } from '../components/Modal';
import { RefreshButton } from '../components/RefreshButton';
import { call, errorMessage } from '../lib/api';

type Filter = 'tous' | 'admin' | 'caissier' | 'inactifs';

const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const ago = (iso: string | null) => {
  if (!iso) return 'Jamais connecté';
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  return d < 30 ? `il y a ${d} j` : new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeZone: 'Africa/Tunis' }).format(new Date(iso));
};
const since = (iso: string) =>
  new Intl.DateTimeFormat('fr-FR', { hourCycle: 'h23', timeZone: 'Africa/Tunis', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export function UsersScreen() {
  const s = useSession();
  const toast = useToast();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [sessions, setSessions] = useState<AuthSession[] | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('tous');
  const [modal, setModal] = useState<{ kind: 'form'; user: UserSummary | null } | { kind: 'delete'; user: UserSummary } | null>(null);

  const load = useCallback(async () => {
    try {
      const [u, se] = await Promise.all([
        call<{ users: UserSummary[] }>('GET', '/users'),
        call<{ sessions: AuthSession[] }>('GET', '/auth/sessions'),
      ]);
      setUsers(u.users);
      setSessions(se.sessions);
      return true;
    } catch (e) {
      toast('error', errorMessage(e));
      return false;
    }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);
  useSync(load);

  /** Comptes, sessions, produits, catégories, stocks et caisse : ce que tous les postes ont enregistré. */
  const refreshAll = async () => {
    const [accounts, catalog] = await Promise.all([load(), s.reloadCatalog(), s.reloadCash()]);
    return accounts && catalog;
  };

  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (users ?? []).filter((u) => {
      if (filter === 'inactifs' ? u.active : !u.active) return false;
      if ((filter === 'admin' || filter === 'caissier') && u.role !== filter) return false;
      return !n || `${u.displayName} ${u.username}`.toLowerCase().includes(n);
    });
  }, [users, q, filter]);

  const toggle = async (u: UserSummary) => {
    try {
      await call('PUT', `/users/${u.id}`, { active: !u.active });
      toast('success', u.active ? `${u.displayName} désactivé : ses sessions sont fermées.` : `${u.displayName} réactivé.`);
      void load();
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const revoke = async (x: AuthSession) => {
    try {
      await call('POST', `/auth/sessions/${x.id}/revoke`, {});
      toast('success', `Session de ${x.userName} fermée : le poste devra se reconnecter.`);
      void load();
    } catch (e) {
      toast('error', errorMessage(e));
    }
  };

  const active = (users ?? []).filter((u) => u.active);
  const count = (f: Filter) => (users ?? []).filter((u) => (f === 'inactifs' ? !u.active : u.active && (f === 'tous' || u.role === f))).length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1>Utilisateurs</h1>
          <div className="sub">Comptes, rôles, mots de passe et sessions de connexion</div>
        </div>
        <div className="actions">
          <DownloadButton disabled={!users || !sessions} build={() => usersDoc(list, sessions!, { tous: 'actifs', admin: 'administrateurs', caissier: 'caissiers', inactifs: 'désactivés' }[filter], q)} />
          <RefreshButton onRefresh={refreshAll} done="Données à jour." />
          <button className="btn btn-primary" onClick={() => setModal({ kind: 'form', user: null })}><Icon name="plus" size={18} />Nouvel utilisateur</button>
        </div>
      </div>
      <div className="page-body">
        <div className="stats">
          <div className="card stat hero"><div className="k"><Icon name="users" size={14} />Comptes actifs</div><div className="v num">{users ? active.length : '—'}</div>
            <div className="delta">{users ? `${users.length - active.length} désactivé${users.length - active.length > 1 ? 's' : ''}` : ''}</div></div>
          <div className="card stat gold"><div className="k"><Icon name="shield" size={14} />Administrateurs</div><div className="v num">{users ? count('admin') : '—'}</div></div>
          <div className="card stat"><div className="k"><Icon name="user" size={14} />Caissiers</div><div className="v num">{users ? count('caissier') : '—'}</div></div>
          <div className="card stat accent"><div className="k"><Icon name="wifi" size={14} />Connectés</div><div className="v num">{sessions ? new Set(sessions.map((x) => x.userId)).size : '—'}</div>
            <div className="delta muted">{sessions ? `${sessions.length} session${sessions.length > 1 ? 's' : ''} ouverte${sessions.length > 1 ? 's' : ''}` : ''}</div></div>
        </div>

        <div className="toolbar">
          <div className="search" style={{ flex: 1, maxWidth: 380 }}>
            <Icon name="search" className="lead" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom ou identifiant" aria-label="Rechercher un utilisateur" />
          </div>
          <div className="seg" role="group" aria-label="Filtre">
            {([['tous', 'Actifs'], ['admin', 'Administrateurs'], ['caissier', 'Caissiers'], ['inactifs', 'Désactivés']] as [Filter, string][]).map(([f, l]) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{l} <span className="muted num">{users ? count(f) : ''}</span></button>
            ))}
          </div>
        </div>

        <table className="table users-table">
          <thead><tr><th>Utilisateur</th><th>Rôle</th><th>Statut</th><th>Dernière activité</th><th className="right">Ventes</th><th className="right" aria-label="Actions" /></tr></thead>
          <tbody>
            {users === null && <tr><td colSpan={6}><div className="empty"><div className="spinner" />Chargement…</div></td></tr>}
            {list.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'inactive'}>
                <td>
                  <div className="row">
                    <span className={`avatar${u.role === 'admin' ? ' admin' : ''}`}>{initials(u.displayName)}</span>
                    <div><div className="cell-title">{u.displayName} {u.id === s.user.id && <span className="badge neutral">vous</span>}</div><div className="cell-sub">{u.username}</div></div>
                  </div>
                </td>
                <td><span className={`badge ${u.role === 'admin' ? 'low' : 'ok'}`}><Icon name={u.role === 'admin' ? 'shield' : 'user'} size={12} />{ROLE_LABELS[u.role]}</span>
                  <div className="cell-sub">{u.role === 'admin' ? 'Tous les droits' : u.permissions ? `${u.permissions.length} autorisation${u.permissions.length > 1 ? 's' : ''} choisie${u.permissions.length > 1 ? 's' : ''}` : 'Autorisations habituelles'}</div></td>
                <td>
                  {!u.active ? <span className="badge out"><Icon name="x" size={12} />Désactivé</span>
                    : u.openSessions > 0 ? <span className="till-pill"><span className="dot" />Connecté</span>
                      : <span className="badge neutral">Hors ligne</span>}
                </td>
                <td className="muted">{ago(u.lastSeenAt)}</td>
                <td className="right num">{u.salesCount}</td>
                <td className="right">
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                    <button className="btn btn-sm" onClick={() => setModal({ kind: 'form', user: u })}><Icon name="edit" size={16} />Modifier</button>
                    {u.id !== s.user.id && (
                      <>
                        <button className={`btn btn-sm ${u.active ? '' : 'btn-primary'}`} onClick={() => void toggle(u)}>{u.active ? 'Désactiver' : 'Réactiver'}</button>
                        <button className="btn btn-sm btn-icon btn-danger" onClick={() => setModal({ kind: 'delete', user: u })} aria-label={`Supprimer ${u.displayName}`} title="Supprimer"><Icon name="trash" size={16} /></button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {users && !list.length && <tr><td colSpan={6}><div className="empty"><Icon name="users" size={32} />Aucun utilisateur pour ce filtre.</div></td></tr>}
          </tbody>
        </table>

        <section className="card card-pad" style={{ marginTop: 18 }}>
          <div className="section-title"><Icon name="shield" /><h2>Sessions ouvertes</h2>
          </div>
          {sessions?.length === 0 && <div className="empty" style={{ padding: 16 }}>Aucune session ouverte.</div>}
          {sessions?.map((x) => (
            <div key={x.id} className="session-row">
              <span className={`avatar${x.role === 'admin' ? ' admin' : ''}`}>{initials(x.userName)}</span>
              <div>
                <div className="cell-title">{x.userName} {x.current && <span className="badge ok">cette session</span>}</div>
                <div className="cell-sub">{ROLE_LABELS[x.role]} · {x.station ?? 'poste inconnu'} · depuis {since(x.createdAt)} · actif {ago(x.lastSeenAt)}</div>
              </div>
              {!x.current && <button className="btn btn-sm btn-danger" onClick={() => void revoke(x)}><Icon name="logout" size={16} />Fermer</button>}
            </div>
          ))}
          <p className="field-hint" style={{ marginBottom: 0 }}>Chaque connexion ouvre une session serveur valable 12 h. Une session fermée ici est immédiatement refusée par le serveur.</p>
        </section>
      </div>

      {modal?.kind === 'form' && <UserForm user={modal.user} self={modal.user?.id === s.user.id} onClose={() => setModal(null)} onSaved={() => { setModal(null); void load(); }} />}
      {modal?.kind === 'delete' && <DeleteUser user={modal.user} onClose={() => setModal(null)} onDone={() => { setModal(null); void load(); }} />}
    </div>
  );
}

const DEFAULT_GRANTS = normalizeGrants(CASHIER_DEFAULT);

function UserForm({ user, self, onClose, onSaved }: { user: UserSummary | null; self: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [username, setUsername] = useState(user?.username ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'caissier');
  const [grants, setGrants] = useState<Permission[]>(user?.permissions ?? DEFAULT_GRANTS);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    if (!displayName.trim() || !username.trim()) return setError('Le nom et l’identifiant sont obligatoires.');
    if (!user && password.length < 6) return setError('Mot de passe : 6 caractères minimum.');
    if (user && password && password.length < 6) return setError('Nouveau mot de passe : 6 caractères minimum.');
    setBusy(true);
    // Liste habituelle : null, le compte suit alors les droits du rôle.
    const permissions = role === 'admin' || JSON.stringify(grants) === JSON.stringify(DEFAULT_GRANTS) ? null : grants;
    try {
      if (!user) {
        await call('POST', '/users', { username: username.trim(), displayName: displayName.trim(), role, permissions, password });
        toast('success', `Compte « ${username.trim()} » créé.`);
      } else {
        const body: Record<string, unknown> = {};
        if (displayName.trim() !== user.displayName) body.displayName = displayName.trim();
        if (username.trim() !== user.username) body.username = username.trim();
        if (role !== user.role) body.role = role;
        const granted = JSON.stringify(permissions) !== JSON.stringify(user.permissions);
        if (granted) body.permissions = permissions;
        if (password) body.password = password;
        if (Object.keys(body).length) await call('PUT', `/users/${user.id}`, body);
        toast('success', password || role !== user.role || granted ? 'Compte modifié : ses sessions ouvertes sont fermées.' : 'Compte modifié.');
      }
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={user ? `Modifier — ${user.displayName}` : 'Nouvel utilisateur'} onClose={onClose} locked={busy} wide
      footer={<><button className="btn" onClick={onClose}>Annuler</button><button className="btn btn-primary" disabled={busy} onClick={() => void save()}><Icon name="check" size={18} />Enregistrer</button></>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid-2">
          <label className="field"><span>Nom affiché</span><input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} data-autofocus /></label>
          <label className="field"><span>Identifiant de connexion</span>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} spellCheck={false} maxLength={32} />
            <span className="field-hint">3 à 32 caractères : lettres sans accent (majuscules ou minuscules), chiffres, . _ -</span>
          </label>
        </div>
        <div className="field">
          <span>Rôle</span>
          <div className="role-pick" role="group" aria-label="Rôle">
            <button type="button" aria-pressed={role === 'caissier'} disabled={self} onClick={() => setRole('caissier')}>
              <Icon name="user" /><strong>Caissier</strong><small>Seulement ce que vous cochez ci-dessous</small>
            </button>
            <button type="button" aria-pressed={role === 'admin'} disabled={self} onClick={() => setRole('admin')}>
              <Icon name="shield" /><strong>Administrateur</strong><small>Tout, dont catalogue, prix, revenus et utilisateurs</small>
            </button>
          </div>
          {self && <span className="field-hint">Vous ne pouvez pas modifier votre propre rôle.</span>}
        </div>
        {role === 'caissier' && (
          <div className="field">
            <div className="spread"><span>Autorisations</span>
              <button type="button" className="link" onClick={() => setGrants(DEFAULT_GRANTS)}>Remettre les autorisations habituelles</button></div>
            <div className="grants" role="group" aria-label="Autorisations">
              {GRANTS.map((g) => (
                <label key={g.perm} className="check">
                  <input type="checkbox" checked={grants.includes(g.perm)} onChange={() => setGrants((l) => toggleGrant(l, g.perm))} />
                  <span><b>{g.label}</b><small>{g.hint}</small></span>
                </label>
              ))}
            </div>
            <span className="field-hint">Le pointage est ouvert à tous. Les comptes et les sauvegardes restent réservés aux administrateurs.</span>
          </div>
        )}
        <label className="field"><span>{user ? 'Nouveau mot de passe (laisser vide pour ne pas changer)' : 'Mot de passe (6 caractères minimum)'}</span>
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
        {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
        <button hidden />
      </form>
    </Modal>
  );
}

function DeleteUser({ user, onClose, onDone }: { user: UserSummary; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [error, setError] = useState('');
  const del = async () => {
    try {
      await call('DELETE', `/users/${user.id}`);
      toast('success', `Compte « ${user.username} » supprimé.`);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Supprimer ${user.displayName} ?`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Annuler</button>
        <button className="btn btn-danger" data-autofocus onClick={() => void del()}><Icon name="trash" size={18} />Supprimer définitivement</button></>}>
      {user.salesCount > 0 ? (
        <div className="notice warning"><Icon name="alert" /><div><strong>Compte avec historique</strong>
          {user.displayName} a encaissé {user.salesCount} vente{user.salesCount > 1 ? 's' : ''}. Pour garder la traçabilité, le serveur refusera la suppression : désactivez plutôt le compte.</div></div>
      ) : (
        <p style={{ margin: 0 }}>Le compte <strong>{user.username}</strong> sera supprimé définitivement. Seuls les comptes sans vente, caisse ni mouvement de stock peuvent être supprimés.</p>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="alert" />{error}</div>}
    </Modal>
  );
}
