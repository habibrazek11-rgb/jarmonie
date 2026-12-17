import { z } from 'zod';
import type { ShopSettings } from '@jarmonie/shared';
import type { Pool, PoolClient } from './db.js';
import { DEFAULT_SETTINGS } from './mappers.js';

export const settingsSchema = z.object({
  shopName: z.string().trim().min(1).max(60),
  addressLines: z.array(z.string().trim().max(80)).max(4),
  phone: z.string().trim().max(40),
  taxId: z.string().trim().max(40),
  ticketFooter: z.string().trim().max(160),
  cashierMaxDiscountPercent: z.number().int().min(0).max(100),
  couponPercent: z.number().int().min(0).max(100),
});

export async function getSettings(db: Pool | PoolClient): Promise<ShopSettings> {
  const { rows } = await db.query(`SELECT value FROM settings WHERE key = 'shop'`);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.value ?? {}) };
}

export async function saveSettings(db: Pool, s: ShopSettings): Promise<ShopSettings> {
  await db.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ('shop', $1, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(s)],
  );
  return s;
}
