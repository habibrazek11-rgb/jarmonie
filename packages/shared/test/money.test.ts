import { describe, expect, it } from 'vitest';
import { computeTotals, formatAmount, formatTND, parseTND } from '../src/money.js';

describe('formatage TND', () => {
  it('affiche trois décimales et groupe les milliers', () => {
    expect(formatAmount(0)).toBe('0,000');
    expect(formatAmount(5)).toBe('0,005');
    expect(formatAmount(12500)).toBe('12,500');
    expect(formatAmount(1234500)).toBe('1 234,500');
    expect(formatTND(7250)).toBe('7,250 TND');
    expect(formatAmount(-1500)).toBe('−1,500');
  });
  it('refuse les montants non entiers', () => {
    expect(() => formatAmount(1.5)).toThrow();
  });
});

describe('saisie TND', () => {
  it('convertit sans flottant', () => {
    expect(parseTND('12')).toBe(12000);
    expect(parseTND('12,5')).toBe(12500);
    expect(parseTND('12.505')).toBe(12505);
    expect(parseTND('0,1')).toBe(100);
    expect(parseTND('1 234,250')).toBe(1234250);
    expect(parseTND('20 TND')).toBe(20000);
  });
  it('rejette les saisies invalides', () => {
    expect(parseTND('')).toBeNull();
    expect(parseTND('12,3456')).toBeNull();
    expect(parseTND('abc')).toBeNull();
    expect(parseTND('-3')).toBeNull();
  });
});

describe('totaux', () => {
  const lines = [{ unitPrice: 12500, quantity: 2 }, { unitPrice: 3333, quantity: 3 }];
  it('calcule le sous-total en millimes', () => {
    expect(computeTotals(lines, { type: 'none' })).toMatchObject({ subtotal: 34999, discount: 0, total: 34999 });
  });
  it('arrondit la remise en pourcentage au millime', () => {
    // 10 % de 34,999 = 3,4999 → 3,500
    expect(computeTotals(lines, { type: 'percent', value: 10 })).toMatchObject({ discount: 3500, total: 31499 });
  });
  it('ticket de réduction : même calcul qu’un pourcentage', () => {
    expect(computeTotals(lines, { type: 'coupon', value: 10 })).toMatchObject({ discount: 3500, total: 31499 });
  });
  it('plafonne la remise en montant au sous-total', () => {
    expect(computeTotals(lines, { type: 'amount', value: 50000 })).toMatchObject({ discount: 34999, total: 0 });
  });
  it('rejette les quantités invalides', () => {
    expect(() => computeTotals([{ unitPrice: 100, quantity: 0 }], { type: 'none' })).toThrow();
    expect(() => computeTotals([{ unitPrice: 100, quantity: 1.5 }], { type: 'none' })).toThrow();
  });
});
