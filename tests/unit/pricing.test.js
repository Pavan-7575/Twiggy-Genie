import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeCartHash,
  computeCartTotals,
  formatInr,
  fromPaise,
  toPaise,
} from '../../src/services/pricing.js';

describe('pricing: integer paise arithmetic', () => {
  it('converts numbers, decimal strings, and Decimal-like objects without float drift', () => {
    assert.equal(toPaise(0), 0);
    assert.equal(toPaise(19.99), 1999);
    assert.equal(toPaise('343.50'), 34350);
    assert.equal(toPaise('0.1') + toPaise('0.2'), 30);
    assert.equal(fromPaise(toPaise(0.1) + toPaise(0.2)), 0.3);
    assert.equal(toPaise({ toString: () => '2000.01' }), 200001);
    assert.equal(toPaise('10.005'), 1001);
    assert.throws(() => toPaise('abc'), TypeError);
    assert.throws(() => toPaise(Number.NaN), TypeError);
  });

  it('formats INR with en-IN grouping', () => {
    assert.equal(formatInr(0), '₹0');
    assert.equal(formatInr(343), '₹343');
    assert.equal(formatInr('1234.50'), '₹1,234.50');
    assert.equal(formatInr(123456), '₹1,23,456');
  });

  it('computes cart totals cleanly without float drift and respects ₹0 default fee', () => {
    const totals = computeCartTotals([
      { dishId: 'D0001', quantity: 2, unitPrice: '0.10' },
      { dishId: 'D0002', quantity: 1, unitPrice: 0.2 },
    ]);
    assert.equal(totals.subtotalPaise, 40);
    assert.equal(totals.subtotal, 0.4);
    assert.equal(totals.deliveryFee, 0);
    assert.equal(totals.total, 0.4);
    assert.equal(totals.itemCount, 3);
    assert.equal(totals.lineItems[0].lineTotal, 0.2);

    const empty = computeCartTotals([], 49);
    assert.equal(empty.total, 0);
    assert.equal(empty.deliveryFee, 0);
    assert.equal(empty.itemCount, 0);
  });

  it('computes deterministic SHA-256 cart hashes sensitive to restaurant, dishId, qty, and price', () => {
    const h1 = computeCartHash({
      restaurantId: 'R001',
      items: [
        { dishId: 'D0002', quantity: 1, unitPrice: '200.00' },
        { dishId: 'D0001', quantity: 2, unitPrice: 150 },
      ],
    });
    const h2 = computeCartHash({
      restaurantId: 'R001',
      items: [
        { dishId: 'D0001', quantity: 2, unitPricePaise: 15000 },
        { dishId: 'D0002', quantity: 1, unitPrice: 200 },
      ],
    });
    const hPriceDrift = computeCartHash({
      restaurantId: 'R001',
      items: [
        { dishId: 'D0001', quantity: 2, unitPrice: 151 },
        { dishId: 'D0002', quantity: 1, unitPrice: 200 },
      ],
    });
    const hQtyDrift = computeCartHash({
      restaurantId: 'R001',
      items: [
        { dishId: 'D0001', quantity: 3, unitPrice: 150 },
        { dishId: 'D0002', quantity: 1, unitPrice: 200 },
      ],
    });
    const hRestDrift = computeCartHash({
      restaurantId: 'R002',
      items: [
        { dishId: 'D0001', quantity: 2, unitPrice: 150 },
        { dishId: 'D0002', quantity: 1, unitPrice: 200 },
      ],
    });

    assert.match(h1, /^[a-f0-9]{64}$/);
    assert.equal(h1, h2);
    assert.notEqual(h1, hPriceDrift);
    assert.notEqual(h1, hQtyDrift);
    assert.notEqual(h1, hRestDrift);
  });
});
