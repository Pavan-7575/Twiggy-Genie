import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CITY_CENTROIDS, SUPPORTED_CITIES, getCityCentroid } from '../../src/config/cities.js';
import { computeEta, haversineKm } from '../../src/services/eta.js';

describe('cities & ETA calculations', () => {
  it('computes exact centroids for all 6 supported cities', () => {
    assert.deepEqual(SUPPORTED_CITIES, [
      'Bengaluru',
      'Mumbai',
      'Delhi',
      'Hyderabad',
      'Pune',
      'Chennai',
    ]);
    for (const city of SUPPORTED_CITIES) {
      const c = CITY_CENTROIDS[city];
      assert.ok(Number.isFinite(c.lat));
      assert.ok(Number.isFinite(c.lng));
      assert.equal(c.label, city);
    }
    assert.equal(getCityCentroid('bangalore')?.label, 'Bengaluru');
    assert.equal(getCityCentroid('  pune ')?.label, 'Pune');
    assert.equal(getCityCentroid('Atlantis'), null);
  });

  it('computes haversine distance accurately', () => {
    assert.equal(haversineKm(12.97, 77.59, 12.97, 77.59), 0);
    const dist = haversineKm(12.9716, 77.5946, 13.0827, 80.2707);
    assert.ok(dist > 280 && dist < 300, `expected ~290 km, got ${dist}`);
  });

  it('uses coordinates precision with exact formula max(prep) + ceil(d*1.3/25*60) + 5', () => {
    const rest = { lat: 12.97, lng: 77.59, city: 'Bengaluru' };
    const user = { latitude: 13.0, longitude: 77.62, city: 'Bengaluru' };
    const rawDist = haversineKm(rest.lat, rest.lng, user.latitude, user.longitude);
    const expectedTravel = Math.ceil(((rawDist * 1.3) / 25) * 60) + 5;

    const eta = computeEta({
      restaurant: rest,
      user,
      prepMinutesList: [10, 22, 15],
    });
    assert.equal(eta.etaPrecision, 'coordinates');
    assert.equal(eta.maxPrepMinutes, 22);
    assert.equal(eta.travelMinutes, expectedTravel);
    assert.equal(eta.etaMinutes, 22 + expectedTravel);
    assert.equal(eta.distanceKm, Number(rawDist.toFixed(2)));
  });

  it('falls back to city_centroid_estimate when user lacks coordinates', () => {
    const rest = { lat: 13.04221, lng: 77.61355, city: 'Bengaluru' };
    const eta = computeEta({
      restaurant: rest,
      user: { city: 'Bengaluru', latitude: null, longitude: null },
      prepMinutesList: [10],
    });
    assert.equal(eta.etaPrecision, 'city_centroid_estimate');
    assert.ok(Number.isFinite(eta.distanceKm));
    assert.ok(Number.isInteger(eta.etaMinutes));
  });

  it('returns unavailable when neither coordinates nor supported user city exist', () => {
    const eta = computeEta({
      restaurant: { lat: 13.04, lng: 77.61 },
      user: { city: 'Nowhere' },
      prepMinutesList: [15],
    });
    assert.equal(eta.etaPrecision, 'unavailable');
    assert.equal(eta.etaMinutes, null);
    assert.equal(eta.distanceKm, null);
    assert.equal(eta.travelMinutes, null);
    assert.equal(eta.maxPrepMinutes, 15);
  });
});
