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
  const pool = new pg.Pool({
    connectionString: normalizeSslMode(opts.connectionString),
    // Schéma de test : option de démarrage (non supportée par le pooler Neon, d'où la connexion directe).
    ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}),
    max: opts.max ?? 10,
    // Ouvrir une connexion vers la base en ligne prend environ 1 s : elles restent ouvertes entre deux actions.
    idleTimeoutMillis: 5 * 60_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  // Connexion inactive coupée par le serveur (mise en veille) : elle est remplacée à la prochaine requête, sans arrêter l'API.
  pool.on('error', (e) => console.warn('[base] connexion inactive fermée :', e.message));
  return pool;
}

export async function withTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && (!constraint || e.constraint === constraint);
}
