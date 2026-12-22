import { readFileSync } from 'node:fs';

const RESTAURANTS_PATH = new URL('../../data/restaurants.json', import.meta.url);

/** @type {readonly string[]} */
export const SUPPORTED_CITIES = Object.freeze([
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
]);

const CITY_ALIASES = Object.freeze({
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  hyderabad: 'Hyderabad',
  pune: 'Pune',
  chennai: 'Chennai',
  madras: 'Chennai',
});

/**
 * Compute exact mean lat/lng centroids from `data/restaurants.json`.
 * @returns {Readonly<Record<string, Readonly<{ lat: number, lng: number, label: string }>>>}
 */
function computeCityCentroids() {
  const restaurants = JSON.parse(readFileSync(RESTAURANTS_PATH, 'utf8'));
  /** @type {Map<string, { latSum: number, lngSum: number, count: number }>} */
  const buckets = new Map();

  for (const restaurant of restaurants) {
    const city = restaurant?.city;
    if (
      typeof city !== 'string' ||
      !Number.isFinite(restaurant.lat) ||
      !Number.isFinite(restaurant.lng)
    ) {
      continue;
    }
    const bucket = buckets.get(city) ?? { latSum: 0, lngSum: 0, count: 0 };
    bucket.latSum += restaurant.lat;
    bucket.lngSum += restaurant.lng;
    bucket.count += 1;
    buckets.set(city, bucket);
  }

  /** @type {Record<string, Readonly<{ lat: number, lng: number, label: string }>>} */
  const centroids = {};
  for (const city of SUPPORTED_CITIES) {
    const bucket = buckets.get(city);
    if (!bucket || bucket.count === 0) {
      throw new Error(
        `Missing restaurant coordinate data to compute centroid for city: ${city}`,
      );
    }
    centroids[city] = Object.freeze({
      lat: Number((bucket.latSum / bucket.count).toFixed(6)),
      lng: Number((bucket.lngSum / bucket.count).toFixed(6)),
      label: city,
    });
  }

  return Object.freeze(centroids);
}

/** Exact city centroid coordinates computed from `data/restaurants.json`. */
export const CITY_CENTROIDS = computeCityCentroids();

/**
 * Look up the canonical city centroid (case-insensitive, supports common aliases
 * such as Bangalore -> Bengaluru).
 *
 * @param {string | null | undefined} city
 * @returns {{ lat: number, lng: number, label: string } | null}
 */
export function getCityCentroid(city) {
  if (typeof city !== 'string') {
    return null;
  }
  const key = city.trim().toLowerCase();
  if (!key) {
    return null;
  }
  const canonical = CITY_ALIASES[key];
  if (!canonical) {
    return null;
  }
  return CITY_CENTROIDS[canonical] ?? null;
}
