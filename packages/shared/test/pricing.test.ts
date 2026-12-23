import { describe, expect, it } from 'vitest';
import { amountToPercent, cleanFamily, formatPercent, marginOf, netCost, parsePercent, percentToAmount, priceFromMargin, productMargin } from '../src/pricing.js';

describe('prix d’achat, remise et marge', () => {
  it('remise en % ↔ montant, au millime près', () => {
    expect(percentToAmount(10_000, 1000)).toBe(1000); // 10 % de 10 TND
    expect(percentToAmount(12_345, 1000)).toBe(1235); // arrondi au millime le plus proche
    expect(amountToPercent(12_345, 1235)).toBe(1000);
    expect(amountToPercent(8_000, 1_000)).toBe(1250);
    expect(amountToPercent(0, 0)).toBe(0);
  });

  it('prix d’achat net', () => {
    expect(netCost(10_000, 1_500)).toBe(8_500);
    expect(netCost(1_000, 2_000)).toBe(0);
  });

  it('la marge donne le prix de vente, arrondi aux 100 millimes supérieurs', () => {
    expect(priceFromMargin(8_500, 3000)).toBe(11_100); // 11,050 → 11,100
    expect(priceFromMargin(10_000, 2500)).toBe(12_500); // pile : pas d'arrondi
    expect(priceFromMargin(10_000, 0)).toBe(10_000);
    expect(priceFromMargin(7_333, 5000, 1)).toBe(11_000); // 10 999,5 → 11 000 au millime
  });

  it('marge réelle d’un prix de vente', () => {
    expect(marginOf(12_500, 10_000)).toBe(2500);
    expect(marginOf(11_100, 8_500)).toBe(3059);
    expect(marginOf(9_000, 10_000)).toBe(-1000);
    expect(marginOf(9_000, null)).toBeNull();
    expect(productMargin({ price: 12_000, purchasePrice: 10_000, purchaseDiscount: 2_000 })).toEqual({ net: 8_000, profit: 4_000, margin: 5000 });
    expect(productMargin({ price: 12_000, purchasePrice: null, purchaseDiscount: 0 })).toBeNull();
  });

  it('saisie et affichage des pourcentages', () => {
    expect(parsePercent('12,5')).toBe(1250);
    expect(parsePercent('12.25 %')).toBe(1225);
    expect(parsePercent('30')).toBe(3000);
    expect(parsePercent('1,234')).toBeNull();
    expect(parsePercent('abc')).toBeNull();
    expect(parsePercent('')).toBeNull();
    expect(formatPercent(1250)).toBe('12,5');
    expect(formatPercent(3000)).toBe('30');
    expect(formatPercent(3059)).toBe('30,59');
    expect(formatPercent(-325)).toBe('−3,25');
  });

  it('famille : espaces superflus retirés', () => {
    expect(cleanFamily('  Miel   de  thym ')).toBe('Miel de thym');
    expect(cleanFamily('   ')).toBeNull();
    expect(cleanFamily(null)).toBeNull();
  });
});
