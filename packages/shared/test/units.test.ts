import { describe, expect, it } from 'vitest';
import { can, contentFromVariant, formatQty, itemsIn, normalizeGrants, parseQty, qtyInput, sameMeasure, toggleGrant } from '../src/index.js';

describe('unités', () => {
  it('affiche dans l’unité choisie', () => {
    expect(formatQty(12, null)).toBe('12');
    expect(formatQty(2500, 'g')).toBe('2 500 g');
    expect(formatQty(2500, 'kg')).toBe('2,5 kg');
    expect(formatQty(1005, 'L')).toBe('1,005 L');
    expect(formatQty(-750, 'kg')).toBe('−0,75 kg');
    expect(qtyInput(2500000, 'kg')).toBe('2500');
  });
  it('relit exactement ce qui est affiché', () => {
    for (const u of [null, 'g', 'kg', 'ml', 'L', 'sachet']) for (const n of [0, 1, 999, 1000, 1250, 123456]) expect(parseQty(qtyInput(n, u), u)).toBe(n);
  });
  it('refuse les saisies ambiguës', () => {
    expect(parseQty('1,5', 'g')).toBeNull();
    expect(parseQty('1,2345', 'kg')).toBeNull();
    expect(parseQty('', 'kg')).toBeNull();
    expect(parseQty('-2', null)).toBeNull();
  });
  it('lit la contenance dans la variante', () => {
    expect(contentFromVariant('250 g', 'kg')).toBe(250);
    expect(contentFromVariant('0,5 L', 'ml')).toBe(500);
    expect(contentFromVariant('33cl', 'ml')).toBe(330);
    expect(contentFromVariant('250 g', 'ml')).toBeNull();
    expect(contentFromVariant('grand', 'g')).toBeNull();
    expect(contentFromVariant('250 g', null)).toBeNull();
  });
  it('compte les articles entiers', () => {
    expect(itemsIn({ stock: 1100, unitQuantity: 250 })).toBe(4);
    expect(sameMeasure('kg', 'g')).toBe(true);
    expect(sameMeasure(null, 'g')).toBe(false);
  });
});

describe('autorisations', () => {
  it('administrateur : tout ; caissier : son rôle, ou la liste choisie', () => {
    expect(can({ role: 'admin', permissions: [] }, 'users.manage')).toBe(true);
    expect(can({ role: 'caissier', permissions: null }, 'sale.create')).toBe(true);
    expect(can({ role: 'caissier' }, 'reports.read')).toBe(false);
    expect(can({ role: 'caissier', permissions: [] }, 'sale.create')).toBe(false);
    expect(can({ role: 'caissier', permissions: [] }, 'hr.clock')).toBe(true);
  });
  it('ajoute ce qui est nécessaire, retire ce qui en dépend', () => {
    expect(normalizeGrants(['sale.discount'])).toEqual(['sale.create', 'sale.discount', 'sale.read']);
    expect(toggleGrant(['stock.read', 'stock.write', 'reports.read'], 'stock.read')).toEqual(['reports.read']);
    expect(toggleGrant([], 'stock.write')).toEqual(['stock.read', 'stock.write']);
  });
});
