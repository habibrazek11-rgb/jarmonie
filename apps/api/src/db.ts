import pg from 'pg';

// bigint (int8) → number : les montants en millimes restent très en deçà de 2^53.
pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError(`Entier hors limites : ${v}`);
  return n;
});

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export interface DbOptions {
  connectionString: string;
  /** Schéma PostgreSQL dédié (tests). Nécessite une connexion directe (non « pooler »). */
  schema?: string;
  max?: number;
  /** Inactive depuis plus longtemps : la connexion est vérifiée avant d'être réutilisée. */
  checkIdleAfterMs?: number;
  /** Durée maximale d'une requête : une connexion coupée en pleine réponse ne bloque pas les suivantes. */
  queryTimeoutMs?: number;
  /** Trajet réseau particulier (essai de coupure) : le certificat reste celui de la base. */
  via?: { host: string; port: number };
}

const CHECK_IDLE_AFTER_MS = 20_000;
const CHECK_TIMEOUT_MS = 3_000;

/**
 * Une connexion peut mourir sans prévenir (PC en veille, Wi-Fi perdu, base redémarrée) : une requête y attendrait sans fin et
 * l'écran afficherait « Le serveur ne répond pas ». Après une pause, elle est donc vérifiée avant d'être réutilisée ; dès qu'une
 * connexion est morte, les plus anciennes sont remplacées sans attendre.
 */
class CheckedPool extends pg.Pool {
  private lastOk = new WeakMap<pg.PoolClient, number>();
  private suspectBefore = 0;
  constructor(cfg: pg.PoolConfig, private checkAfter: number) {
    super(cfg);
    this.on('connect', (c) => { this.lastOk.set(c, Date.now()); });
    this.on('release', (err, c) => {
      if (!err) this.lastOk.set(c, Date.now());
      else if (/timeout/i.test(String((err as Error).message))) this.suspectBefore = Math.max(this.suspectBefore, Date.now() - (cfg.query_timeout ?? CHECK_TIMEOUT_MS));
    });
  }

  private async checkedOut(): Promise<pg.PoolClient> {
    for (;;) {
      const c = await super.connect();
      const seen = this.lastOk.get(c) ?? 0;
      if (seen > this.suspectBefore && Date.now() - seen < this.checkAfter) return c;
      if (seen <= this.suspectBefore) { c.release(true); continue; }
      try {
        await c.query({ text: 'SELECT 1', query_timeout: CHECK_TIMEOUT_MS } as pg.QueryConfig);
        this.lastOk.set(c, Date.now());
        return c;
      } catch {
        // Tout ce qui n'a pas servi depuis le début de cette attente est suspect.
        this.suspectBefore = Math.max(this.suspectBefore, Date.now() - CHECK_TIMEOUT_MS);
        c.release(true);
      }
    }
  }

  /** Utilisée aussi par pool.query(), qui passe une fonction de rappel. */
  override connect(): Promise<pg.PoolClient>;
  override connect(cb: (err: Error | undefined, client: pg.PoolClient | undefined, done: (release?: any) => void) => void): void;
  override connect(cb?: (err: Error | undefined, client: pg.PoolClient | undefined, done: (release?: any) => void) => void): Promise<pg.PoolClient> | void {
    const p = this.checkedOut();
    if (!cb) return p;
    p.then((c) => cb(undefined, c, (e) => c.release(e)), (e) => cb(e, undefined, () => undefined));
  }
}

/** Même base, par un autre trajet réseau. */
function through(url: string, via: { host: string; port: number }): pg.PoolConfig {
  const u = new URL(url);
  return { ...via, user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1), ssl: { servername: u.hostname } };
}

/**
 * Neon fournit des URL en sslmode=require ; pg 8 l'applique déjà comme verify-full (certificat vérifié).
 * On l'explicite pour conserver cette vérification stricte lors du passage à pg 9.
 */
export function normalizeSslMode(url: string): string {
  return url.replace(/([?&])sslmode=(require|prefer|verify-ca)(?=&|$)/, '$1sslmode=verify-full');
}

export function createPool(opts: DbOptions): pg.Pool {
  if (opts.schema && !/^[a-z_][a-z0-9_]*$/.test(opts.schema)) throw new Error('Nom de schéma invalide');
  const pool = new CheckedPool({
    ...(opts.via ? through(opts.connectionString, opts.via) : { connectionString: normalizeSslMode(opts.connectionString) }),
    // Schéma de test : option de démarrage (non supportée par le pooler Neon, d'où la connexion directe).
    ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}),
    max: opts.max ?? 10,
    // Ouvrir une connexion vers la base en ligne prend environ 1 s : elles restent ouvertes entre deux actions.
    idleTimeoutMillis: 5 * 60_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ...(opts.queryTimeoutMs ? { query_timeout: opts.queryTimeoutMs } : {}),
  }, opts.checkIdleAfterMs ?? CHECK_IDLE_AFTER_MS);
  // Connexion inactive coupée par le serveur (mise en veille) : elle est remplacée à la prochaine requête, sans arrêter l'API.
  pool.on('error', (e) => console.warn('[base] connexion inactive fermée :', e.message));
  return pool;
}

export async function withTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // Annulation impossible : la connexion ne resservira pas.
    await client.query('ROLLBACK').catch((e: Error) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
  }
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && (!constraint || e.constraint === constraint);
}
