import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite, PGliteOptions } from '@electric-sql/pglite';
import type { Pool } from '../db.js';

/** Force l'écriture physique d'un fichier (protection contre une coupure de courant). */
export function syncFile(path: string) {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r+');
    fsyncSync(fd);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // Fichier recyclé entre la lecture du dossier et l'ouverture : rien à écrire.
    if (code !== 'ENOENT') throw e;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function syncTree(dir: string) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) syncTree(p);
    else if (e.isFile()) syncFile(p);
  }
}

const READ_ONLY = /^\s*(select|show|begin|rollback)\b/i;

interface Result { rows: any[]; rowCount: number }

/**
 * PostgreSQL embarqué (PGlite) présenté comme un pg.Pool, pour réutiliser l'API sans la modifier.
 * Il n'existe qu'une connexion : chaque client obtenu par connect() la garde jusqu'à release(), les autres attendent.
 * Les transactions sont donc strictement successives.
 */
class LocalPool {
  private tail: Promise<void> = Promise.resolve();
  private ended = false;

  constructor(private readonly db: PGlite, private readonly dataDir: string) {}

  private async lock(): Promise<() => void> {
    if (this.ended) throw new Error('Base locale fermée');
    let free!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((r) => { free = r; });
    await previous;
    return free;
  }

  /**
   * PGlite ne transmet pas fsync au disque : on le fait ici. Le journal (WAL) suffit à rejouer
   * toute transaction validée, il est donc écrit physiquement avant de répondre à la caisse.
   */
  private flush() {
    const wal = join(this.dataDir, 'pg_wal');
    for (const f of readdirSync(wal)) if (/^[0-9A-F]{24}$/.test(f)) syncFile(join(wal, f));
  }

  private async run(text: string, params: unknown[] | undefined, state: { tx: boolean }): Promise<Result> {
    const head = text.trimStart().slice(0, 12).toUpperCase();
    let out: Result;
    if (params?.length) {
      const r = await this.db.query<any>(text, params as any[]);
      out = { rows: r.rows, rowCount: r.rows.length || r.affectedRows || 0 };
    } else {
      const all = await this.db.exec(text);
      const r = all.at(-1);
      out = { rows: r?.rows ?? [], rowCount: r?.rows.length || r?.affectedRows || 0 };
    }
    if (head.startsWith('BEGIN')) state.tx = true;
    const ends = head.startsWith('COMMIT');
    if (ends || head.startsWith('ROLLBACK')) state.tx = false;
    if (ends || (!state.tx && !READ_ONLY.test(text))) this.flush();
    return out;
  }

  async query(text: string, params?: unknown[]): Promise<Result> {
    const free = await this.lock();
    try {
      return await this.run(text, params, { tx: false });
    } finally {
      free();
    }
  }

  async connect() {
    const free = await this.lock();
    const state = { tx: false };
    let released = false;
    return {
      query: (text: string, params?: unknown[]) => {
        if (released) throw new Error('Client déjà libéré');
        return this.run(text, params, state);
      },
      release: () => {
        if (released) return;
        released = true;
        // Une transaction laissée ouverte ne doit jamais déborder sur le client suivant.
        if (state.tx) void this.db.exec('ROLLBACK').catch(() => undefined).finally(free);
        else free();
      },
    };
  }

  async end() {
    if (this.ended) return;
    const free = await this.lock();
    this.ended = true;
    await this.db.close();
    syncTree(this.dataDir);
    free();
  }
}

/** Ouvre (ou crée) la base du poste. `open` fournit PGlite : le module WebAssembly est chargé par l'appelant. */
export async function openLocalPool(dataDir: string, create: (o: PGliteOptions) => Promise<PGlite>): Promise<Pool> {
  const fresh = !existsSync(join(dataDir, 'PG_VERSION'));
  mkdirSync(dataDir, { recursive: true });
  const db = await create({
    dataDir,
    parsers: {
      // Comme l'API en ligne : bigint (int8) → number, les montants restent très en deçà de 2^53.
      20: (v: string) => {
        const n = Number(v);
        if (!Number.isSafeInteger(n)) throw new RangeError(`Entier hors limites : ${v}`);
        return n;
      },
    },
  });
  if (fresh) {
    await db.exec('CHECKPOINT');
    syncTree(dataDir);
  }
  return new LocalPool(db, dataDir) as unknown as Pool;
}
