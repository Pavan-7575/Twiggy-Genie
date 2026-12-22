import { getCityCentroid } from '../config/cities.js';

const EARTH_RADIUS_KM = 6371;
const ROAD_DISTANCE_FACTOR = 1.3;
const AVERAGE_CITY_SPEED_KMH = 25;
const HANDOFF_BUFFER_MINUTES = 5;

/**
 * Compute great-circle distance in kilometers between two WGS-84 coordinates.
 *
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function haversineKm(lat1, lng1, lat2, lng2) {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    throw new TypeError('haversineKm requires 4 finite coordinate numbers.');
  }

  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Compute delivery ETA using:
 * - `travelMinutes = Math.ceil(distanceKm * 1.3 / 25 * 60) + 5`
 * - `etaMinutes = max(prepMinutesList) + travelMinutes`
 * - `etaPrecision`:
 *   - `'coordinates'` when both restaurant & user lat/lng are valid numbers
 *   - `'city_centroid_estimate'` when user lacks exact coordinates but has a supported city
 *   - `'unavailable'` when coordinates/centroid cannot be resolved
 *
 * @param {{
 *   restaurant: { lat?: number | null, lng?: number | null, city?: string | null },
 *   user: { latitude?: number | null, longitude?: number | null, lat?: number | null, lng?: number | null, city?: string | null },
 *   prepMinutesList?: number[]
 * }} input
 * @returns {{
 *   etaMinutes: number | null,
 *   etaPrecision: 'coordinates' | 'city_centroid_estimate' | 'unavailable',
 *   distanceKm: number | null,
 *   travelMinutes: number | null,
 *   maxPrepMinutes: number | null
 * }}
 */
export function computeEta({ restaurant, user, prepMinutesList = [] }) {
  const validPreps = Array.isArray(prepMinutesList)
    ? prepMinutesList.filter((m) => Number.isFinite(m) && m >= 0)
    : [];
  const maxPrepMinutes =
    validPreps.length > 0 ? Math.max(...validPreps) : null;

  const restLat = restaurant?.lat;
  const restLng = restaurant?.lng;
  if (!Number.isFinite(restLat) || !Number.isFinite(restLng)) {
    return {
      etaMinutes: null,
      etaPrecision: 'unavailable',
      distanceKm: null,
      travelMinutes: null,
      maxPrepMinutes,
    };
  }

  const userLat = user?.latitude ?? user?.lat;
  const userLng = user?.longitude ?? user?.lng;

  /** @type {number | null} */
  let targetLat = null;
  /** @type {number | null} */
  let targetLng = null;
  /** @type {'coordinates' | 'city_centroid_estimate' | 'unavailable'} */
  let etaPrecision = 'unavailable';

  if (Number.isFinite(userLat) && Number.isFinite(userLng)) {
    targetLat = userLat;
    targetLng = userLng;
    etaPrecision = 'coordinates';
  } else {
    const centroid = getCityCentroid(user?.city);
    if (centroid) {
      targetLat = centroid.lat;
      targetLng = centroid.lng;
      etaPrecision = 'city_centroid_estimate';
    }
  }

  if (targetLat === null || targetLng === null) {
    return {
      etaMinutes: null,
      etaPrecision: 'unavailable',
      distanceKm: null,
      travelMinutes: null,
      maxPrepMinutes,
    };
  }

  const rawDistanceKm = haversineKm(restLat, restLng, targetLat, targetLng);
  const distanceKm = Number(rawDistanceKm.toFixed(2));
  const travelMinutes =
    Math.ceil(
      ((rawDistanceKm * ROAD_DISTANCE_FACTOR) / AVERAGE_CITY_SPEED_KMH) * 60,
    ) + HANDOFF_BUFFER_MINUTES;

  return {
    etaMinutes: maxPrepMinutes === null ? null : maxPrepMinutes + travelMinutes,
    etaPrecision,
    distanceKm,
    travelMinutes,
    maxPrepMinutes,
  };
}
