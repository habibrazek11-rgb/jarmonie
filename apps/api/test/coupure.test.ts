import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, withTransaction, type Pool } from '../src/db.js';
import { LOCAL, TEST_URL } from './helpers.js';

/** Relais entre le serveur et la base : peut « geler » les connexions ouvertes, comme une mise en veille du PC ou un Wi-Fi perdu. */
function relay(host: string, port: number) {
  const open = new Set<{ frozen: boolean }>();
  const server = net.createServer((a) => {
    const b = net.connect(port, host);
    const link = { frozen: false };
    open.add(link);
    const pipe = (from: net.Socket, to: net.Socket) => from.on('data', (d) => { if (!link.frozen) to.write(d); });
    pipe(a, b);
    pipe(b, a);
    for (const [x, y] of [[a, b], [b, a]] as const) { x.on('error', () => y.destroy()); x.on('close', () => { if (!link.frozen) y.destroy(); }); }
  });
  return {
    server, freeze: () => { for (const l of open) l.frozen = true; },
    listen: () => new Promise<number>((r) => { server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)); }),
  };
}

describe.skipIf(LOCAL || !TEST_URL)('coupure du réseau', () => {
  let pool: Pool;
  let link: ReturnType<typeof relay>;
  beforeAll(async () => {
    const u = new URL(TEST_URL!);
    link = relay(u.hostname, Number(u.port || 5432));
    const port = await link.listen();
    // Le certificat reste vérifié pour le vrai serveur : seul le trajet passe par le relais.
    pool = createPool({ connectionString: TEST_URL!, max: 6, checkIdleAfterMs: 0, via: { host: '127.0.0.1', port } });
  });
  afterAll(async () => { link.server.close(); await Promise.race([pool.end(), new Promise((r) => setTimeout(r, 1000))]); });

  it('connexions mortes : remplacées, sans attendre ni bloquer les écrans', async () => {
    await Promise.all(Array.from({ length: 6 }, () => pool.query('SELECT 1')));
    link.freeze();
    const t = Date.now();
    const r = await Promise.all([...Array.from({ length: 8 }, () => pool.query('SELECT 1 AS n').then((x) => x.rows[0].n)), withTransaction(pool, async (c) => (await c.query('SELECT 1 AS n')).rows[0].n)]);
    expect(r).toEqual(Array(9).fill(1));
    expect(Date.now() - t).toBeLessThan(10_000); // l'application attend 15 s au plus
  }, 40_000);

  it('coupure en pleine requête : rendue vite, puis tout repart', async () => {
    const other = createPool({ connectionString: TEST_URL!, max: 4, queryTimeoutMs: 2_000, via: { host: '127.0.0.1', port: (link.server.address() as net.AddressInfo).port } });
    await Promise.all(Array.from({ length: 4 }, () => other.query('SELECT 1')));
    link.freeze();
    const r = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => (i ? other.query('SELECT 1') : withTransaction(other, (c) => c.query('SELECT 1')))));
    expect(r.every((x) => x.status === 'rejected')).toBe(true);
    const t = Date.now();
    await Promise.all(Array.from({ length: 6 }, () => other.query('SELECT 1')));
    expect(Date.now() - t).toBeLessThan(6_000);
    await other.end();
  }, 40_000);
});
