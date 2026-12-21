import { describe, expect, it } from 'vitest';
import { can, computeTotals, formatPhone, messageLink, nextBirthday, normalizeGrants, normalizePhone, pickChannel, pointsBlocks, refundDue } from '../src/index.js';

describe('Club Jar’Monie', () => {
  it('numéros de téléphone', () => {
    for (const v of ['20123456', '20 123 456', '20.123.456', '+216 20 123 456', '00216-20123456', '216 20 123 456']) expect(normalizePhone(v)).toBe('+21620123456');
    expect(normalizePhone('+33 6 12 34 56 78')).toBe('+33612345678');
    for (const v of ['', '123', '2012345', '10123456', '+21610123456', '201234567', 'abc']) expect(normalizePhone(v)).toBeNull();
    expect(formatPhone('+21620123456')).toBe('20 123 456');
    expect(formatPhone('+33612345678')).toBe('+33612345678');
  });

  it('anniversaire le plus proche', () => {
    expect(nextBirthday(25, 12, '2026-12-21')).toEqual({ date: '2026-12-25', year: 2026, inDays: 4 });
    expect(nextBirthday(2, 1, '2026-12-31')).toEqual({ date: '2027-01-02', year: 2027, inDays: 2 });
    expect(nextBirthday(31, 12, '2027-01-02')).toEqual({ date: '2026-12-31', year: 2026, inDays: -2 }); // envoi tardif : année fêtée
    expect(nextBirthday(29, 2, '2027-02-20').date).toBe('2027-02-28');
    expect(nextBirthday(29, 2, '2028-02-20').date).toBe('2028-02-29');
  });

  it('points et remboursement proportionnel', () => {
    const s = { pointsBlock: 100_000, pointsValue: 3_000 };
    expect(pointsBlocks(99_999, s)).toBe(0);
    expect(pointsBlocks(250_000, s)).toBe(2);
    expect(pointsBlocks(250_000, s, 5_000)).toBe(1); // pas plus que le panier
    expect(pointsBlocks(-5_000, s)).toBe(0);
    const sale = { subtotal: 10_000, total: 9_999 };
    const parts = [refundDue(sale, 0, 3_333), refundDue(sale, 3_333, 6_666), refundDue(sale, 6_666, 10_000)];
    expect(parts.reduce((a, b) => a + b)).toBe(9_999);
    expect(refundDue({ subtotal: 900_000_000_000, total: 899_999_999_999 }, 0, 900_000_000_000)).toBe(899_999_999_999);
    expect(computeTotals([{ unitPrice: 10_000, quantity: 1 }], { type: 'reward', rewardId: 1, mode: 'pourcentage', value: 50 }).total).toBe(5_000);
    expect(computeTotals([{ unitPrice: 10_000, quantity: 1 }], { type: 'points', value: 3_000 }).total).toBe(7_000);
  });

  it('un seul canal, et des liens sûrs', () => {
    expect(pickChannel(['email', 'sms'], ['email', 'whatsapp', 'sms'])).toBe('sms');
    expect(pickChannel(['whatsapp'], ['sms'])).toBeNull();
    const text = 'Bonjour & à bientôt\n#1';
    expect(messageLink({ channel: 'whatsapp', address: '+21620123456', subject: null, text })).toBe('https://wa.me/21620123456?text=Bonjour%20%26%20%C3%A0%20bient%C3%B4t%0A%231');
    expect(messageLink({ channel: 'email', address: 'a?cc=b@x.tn', subject: 'Fête & co', text })).toBe('mailto:a%3Fcc%3Db@x.tn?subject=F%C3%AAte%20%26%20co&body=Bonjour%20%26%20%C3%A0%20bient%C3%B4t%0D%0A%231');
  });

  it('le Club complet n’est jamais accordable à un caissier', () => {
    expect(normalizeGrants(['club.manage', 'sale.refund'])).toEqual(['sale.read', 'sale.refund']);
    expect(can({ role: 'caissier', permissions: null }, 'club.manage')).toBe(false);
    expect(can({ role: 'caissier', permissions: null }, 'sale.refund')).toBe(false);
    expect(can({ role: 'admin' }, 'club.manage')).toBe(true);
  });
});
