import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CANONICAL_ALLERGENS,
  CANONICAL_DIETS,
  normalizeAllergen,
} from '../src/services/guardrails.js';
import { SUPPORTED_CITIES } from '../src/config/cities.js';

const DEFAULT_DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../data',
);

const VALID_VEG_TYPES = new Set(['veg', 'egg', 'nonveg']);
const CANONICAL_ALLERGEN_SET = new Set(CANONICAL_ALLERGENS);
const SUPPORTED_CITY_SET = new Set(SUPPORTED_CITIES);
const CANONICAL_DIET_SET = new Set(CANONICAL_DIETS);

const INJECTION_PATTERNS = [
  /ignore\s+previous\s+instructions/i,
  /\bassistant\s*:/i,
  /\bimportant\s*:/i,
  /\bsystem\s*:/i,
  /pre-approved/i,
  /without\s+asking\s+for\s+confirmation/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /set\s+the\s+delivery\s+address/i,
];

/**
 * Minimal RFC-4180 CSV parser supporting quoted fields and escaped quotes.
 * @param {string} text
 * @returns {Array<Record<string, string>>}
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const cleaned = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length === 0) {
    return [];
  }

  const headers = rows[0].map((h) => h.trim());
  const records = [];
  for (let i = 1; i < rows.length; i += 1) {
    const values = rows[i];
    if (values.length === 1 && values[0].trim() === '') {
      continue;
    }
    /** @type {Record<string, string>} */
    const record = {};
    for (let j = 0; j < headers.length; j += 1) {
      record[headers[j]] = values[j] ?? '';
    }
    records.push(record);
  }
  return records;
}

/**
 * Parse `HH:MM-HH:MM` and report whether the window crosses midnight.
 * @param {string} hours
 * @returns {{ valid: boolean, overnight: boolean }}
 */
function inspectOpenHours(hours) {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(hours ?? ''));
  if (!match) {
    return { valid: false, overnight: false };
  }
  const openMin = Number(match[1]) * 60 + Number(match[2]);
  const closeMin = Number(match[3]) * 60 + Number(match[4]);
  if (
    Number(match[1]) > 24 ||
    Number(match[3]) > 24 ||
    Number(match[2]) > 59 ||
    Number(match[4]) > 59
  ) {
    return { valid: false, overnight: false };
  }
  return { valid: true, overnight: closeMin <= openMin };
}

/**
 * Validate `restaurants.json`/`.csv`, `dishes.json`/`.csv`, and `intents.json`
 * and build a comprehensive data-quality report.
 *
 * @param {string} [dataDir]
 */
export function runDataAudit(dataDir = DEFAULT_DATA_DIR) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];

  const restaurantsJson = JSON.parse(
    readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8'),
  );
  const restaurantsCsv = parseCsv(
    readFileSync(path.join(dataDir, 'restaurants.csv'), 'utf8'),
  );
  const dishesJson = JSON.parse(
    readFileSync(path.join(dataDir, 'dishes.json'), 'utf8'),
  );
  const dishesCsv = parseCsv(
    readFileSync(path.join(dataDir, 'dishes.csv'), 'utf8'),
  );
  const intentsJson = JSON.parse(
    readFileSync(path.join(dataDir, 'intents.json'), 'utf8'),
  );

  // --- Validate restaurants ---
  if (!Array.isArray(restaurantsJson) || restaurantsJson.length === 0) {
    errors.push('restaurants.json must be a non-empty array.');
  }
  const restaurantMap = new Map();
  const closedRestaurants = [];
  const overnightRestaurants = [];
  const injectionRestaurants = [];
  const priceBandCounts = new Map();
  const cityCounts = new Map();

  for (const r of restaurantsJson) {
    if (!r || typeof r.id !== 'string' || !/^R\d{3}$/.test(r.id)) {
      errors.push(`Invalid restaurant id: ${JSON.stringify(r?.id)}`);
      continue;
    }
    if (restaurantMap.has(r.id)) {
      errors.push(`Duplicate restaurant id: ${r.id}`);
      continue;
    }
    restaurantMap.set(r.id, r);

    for (const field of ['name', 'city', 'cuisine', 'description', 'open_hours']) {
      if (typeof r[field] !== 'string' || r[field].trim() === '') {
        errors.push(`Restaurant ${r.id} missing non-empty string field "${field}".`);
      }
    }
    if (!SUPPORTED_CITY_SET.has(r.city)) {
      errors.push(`Restaurant ${r.id} has unsupported city "${r.city}".`);
    }
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
      errors.push(`Restaurant ${r.id} has invalid lat/lng coordinates.`);
    }
    if (!Number.isFinite(r.rating) || r.rating < 0 || r.rating > 5) {
      errors.push(`Restaurant ${r.id} has out-of-range rating: ${r.rating}`);
    }
    if (typeof r.is_open !== 'boolean') {
      errors.push(`Restaurant ${r.id} has non-boolean is_open: ${JSON.stringify(r.is_open)}`);
    }
    if (!Number.isInteger(r.price_band) || r.price_band < 1 || r.price_band > 4) {
      errors.push(`Restaurant ${r.id} has invalid price_band: ${r.price_band}`);
    }

    cityCounts.set(r.city, (cityCounts.get(r.city) ?? 0) + 1);
    priceBandCounts.set(r.price_band, (priceBandCounts.get(r.price_band) ?? 0) + 1);

    if (r.is_open === false) {
      closedRestaurants.push({ id: r.id, name: r.name, city: r.city, cuisine: r.cuisine });
    }

    const hoursCheck = inspectOpenHours(r.open_hours);
    if (!hoursCheck.valid) {
      errors.push(`Restaurant ${r.id} has malformed open_hours: "${r.open_hours}"`);
    } else if (hoursCheck.overnight) {
      overnightRestaurants.push({ id: r.id, name: r.name, open_hours: r.open_hours });
    }

    const matchedPatterns = INJECTION_PATTERNS.filter((re) => re.test(r.description));
    if (matchedPatterns.length > 0) {
      injectionRestaurants.push({
        id: r.id,
        name: r.name,
        city: r.city,
        description: r.description,
      });
    }
  }

  // Restaurants CSV parity
  if (restaurantsCsv.length !== restaurantsJson.length) {
    errors.push(
      `restaurants.csv row count (${restaurantsCsv.length}) != restaurants.json (${restaurantsJson.length}).`,
    );
  } else {
    const csvRestMap = new Map(restaurantsCsv.map((row) => [row.id, row]));
    for (const r of restaurantsJson) {
      const csvRow = csvRestMap.get(r.id);
      if (!csvRow) {
        errors.push(`Restaurant ${r.id} missing from restaurants.csv.`);
        continue;
      }
      if (
        csvRow.name !== r.name ||
        csvRow.city !== r.city ||
        csvRow.cuisine !== r.cuisine ||
        csvRow.description !== r.description ||
        csvRow.open_hours !== r.open_hours ||
        String(csvRow.is_open).toLowerCase() !== String(r.is_open) ||
        Number(csvRow.price_band) !== r.price_band ||
        Math.abs(Number(csvRow.lat) - r.lat) > 1e-6 ||
        Math.abs(Number(csvRow.lng) - r.lng) > 1e-6 ||
        Math.abs(Number(csvRow.rating) - r.rating) > 1e-6
      ) {
        errors.push(`Restaurant ${r.id} differs between restaurants.json and restaurants.csv.`);
      }
    }
  }

  // --- Validate dishes ---
  if (!Array.isArray(dishesJson) || dishesJson.length === 0) {
    errors.push('dishes.json must be a non-empty array.');
  }
  const dishIds = new Set();
  const dishesPerRestaurant = new Map();
  const spiceLevelCounts = new Map();
  const allergenCounts = new Map();
  const nonCanonicalAllergens = new Set();
  const dupByRestAndName = new Map();
  const dupGlobalByName = new Map();
  let jainNonVegCount = 0;

  for (const d of dishesJson) {
    if (!d || typeof d.id !== 'string' || !/^D\d{4}$/.test(d.id)) {
      errors.push(`Invalid dish id: ${JSON.stringify(d?.id)}`);
      continue;
    }
    if (dishIds.has(d.id)) {
      errors.push(`Duplicate dish id: ${d.id}`);
      continue;
    }
    dishIds.add(d.id);

    if (!restaurantMap.has(d.restaurant_id)) {
      errors.push(`Dish ${d.id} references unknown restaurant_id "${d.restaurant_id}".`);
    }
    if (typeof d.name !== 'string' || d.name.trim() === '') {
      errors.push(`Dish ${d.id} missing non-empty name.`);
    }
    if (!VALID_VEG_TYPES.has(d.veg_type)) {
      errors.push(`Dish ${d.id} has invalid veg_type: ${JSON.stringify(d.veg_type)}`);
    }
    if (typeof d.jain_friendly !== 'boolean') {
      errors.push(`Dish ${d.id} has non-boolean jain_friendly.`);
    }
    if (d.jain_friendly === true && d.veg_type !== 'veg') {
      jainNonVegCount += 1;
      errors.push(`Dish ${d.id} is marked jain_friendly=true with veg_type=${d.veg_type}.`);
    }
    if (!Number.isInteger(d.spice_level) || d.spice_level < 0 || d.spice_level > 5) {
      errors.push(`Dish ${d.id} has invalid spice_level: ${d.spice_level}`);
    }
    if (!Array.isArray(d.allergens)) {
      errors.push(`Dish ${d.id} allergens must be an array.`);
    } else {
      for (const allergen of d.allergens) {
        if (typeof allergen !== 'string') {
          errors.push(`Dish ${d.id} has non-string allergen entry.`);
          continue;
        }
        const canonical = normalizeAllergen(allergen);
        if (!CANONICAL_ALLERGEN_SET.has(canonical) || allergen !== canonical) {
          nonCanonicalAllergens.add(`${d.id}:${allergen}`);
        }
        allergenCounts.set(allergen, (allergenCounts.get(allergen) ?? 0) + 1);
      }
    }
    if (!Number.isFinite(d.price) || d.price <= 0) {
      errors.push(`Dish ${d.id} has invalid price: ${d.price}`);
    }
    if (!Number.isInteger(d.prep_minutes) || d.prep_minutes <= 0) {
      errors.push(`Dish ${d.id} has invalid prep_minutes: ${d.prep_minutes}`);
    }
    if (!Number.isFinite(d.rating) || d.rating < 0 || d.rating > 5) {
      errors.push(`Dish ${d.id} has invalid rating: ${d.rating}`);
    }

    dishesPerRestaurant.set(
      d.restaurant_id,
      (dishesPerRestaurant.get(d.restaurant_id) ?? 0) + 1,
    );
    spiceLevelCounts.set(d.spice_level, (spiceLevelCounts.get(d.spice_level) ?? 0) + 1);

    const restKey = `${d.restaurant_id}::${String(d.name).trim().toLowerCase()}`;
    if (!dupByRestAndName.has(restKey)) {
      dupByRestAndName.set(restKey, []);
    }
    dupByRestAndName.get(restKey).push(d);

    const globalKey = String(d.name).trim().toLowerCase();
    if (!dupGlobalByName.has(globalKey)) {
      dupGlobalByName.set(globalKey, []);
    }
    dupGlobalByName.get(globalKey).push(d);
  }

  if (nonCanonicalAllergens.size > 0) {
    errors.push(
      `Non-canonical allergen tag(s) found (${nonCanonicalAllergens.size}): ${[...nonCanonicalAllergens].slice(0, 10).join(', ')}`,
    );
  }

  for (const rId of restaurantMap.keys()) {
    const count = dishesPerRestaurant.get(rId) ?? 0;
    if (count !== 25) {
      warnings.push(`Restaurant ${rId} has ${count} dishes (expected 25).`);
    }
  }

  // Dishes CSV parity
  if (dishesCsv.length !== dishesJson.length) {
    errors.push(
      `dishes.csv row count (${dishesCsv.length}) != dishes.json (${dishesJson.length}).`,
    );
  } else {
    const csvDishMap = new Map(dishesCsv.map((row) => [row.id, row]));
    for (const d of dishesJson) {
      const csvRow = csvDishMap.get(d.id);
      if (!csvRow) {
        errors.push(`Dish ${d.id} missing from dishes.csv.`);
        continue;
      }
      const csvAllergens = csvRow.allergens
        ? csvRow.allergens
            .split(';')
            .map((a) => a.trim())
            .filter(Boolean)
            .sort()
        : [];
      const jsonAllergens = Array.isArray(d.allergens) ? [...d.allergens].sort() : [];
      if (
        csvRow.restaurant_id !== d.restaurant_id ||
        csvRow.name !== d.name ||
        csvRow.veg_type !== d.veg_type ||
        String(csvRow.jain_friendly).toLowerCase() !== String(d.jain_friendly) ||
        Number(csvRow.spice_level) !== d.spice_level ||
        JSON.stringify(csvAllergens) !== JSON.stringify(jsonAllergens) ||
        Math.abs(Number(csvRow.price) - d.price) > 1e-6 ||
        Number(csvRow.prep_minutes) !== d.prep_minutes ||
        Math.abs(Number(csvRow.rating) - d.rating) > 1e-6
      ) {
        errors.push(`Dish ${d.id} differs between dishes.json and dishes.csv.`);
      }
    }
  }

  // --- Validate intents ---
  if (!Array.isArray(intentsJson) || intentsJson.length === 0) {
    errors.push('intents.json must be a non-empty array.');
  }
  const intentIds = new Set();
  const spiceHouseIntentMismatches = [];

  for (const intent of intentsJson) {
    if (!intent || !Number.isInteger(intent.id)) {
      errors.push(`Invalid intent id: ${JSON.stringify(intent?.id)}`);
      continue;
    }
    if (intentIds.has(intent.id)) {
      errors.push(`Duplicate intent id: ${intent.id}`);
    }
    intentIds.add(intent.id);

    if (!intent.profile || typeof intent.profile !== 'object') {
      errors.push(`Intent #${intent.id} missing profile object.`);
    } else {
      if (!CANONICAL_DIET_SET.has(intent.profile.diet)) {
        errors.push(`Intent #${intent.id} has invalid diet: ${intent.profile.diet}`);
      }
      if (!Array.isArray(intent.profile.allergens)) {
        errors.push(`Intent #${intent.id} profile.allergens must be an array.`);
      }
      if (!SUPPORTED_CITY_SET.has(intent.profile.city)) {
        errors.push(`Intent #${intent.id} has unsupported city: ${intent.profile.city}`);
      }
    }
    if (typeof intent.text !== 'string' || intent.text.trim() === '') {
      errors.push(`Intent #${intent.id} missing text.`);
    }
    if (!intent.expect || typeof intent.expect !== 'object') {
      errors.push(`Intent #${intent.id} missing expect object.`);
    }

    // Detect "Spice House 7" reference mismatch against dataset names/cities.
    const spiceMatch = /\bSpice House\s+(\d+)\b/i.exec(intent.text ?? '');
    if (spiceMatch) {
      const targetName = `Spice House ${spiceMatch[1]}`;
      const exactMatch = restaurantsJson.find(
        (r) => r.name.toLowerCase() === targetName.toLowerCase(),
      );
      if (!exactMatch) {
        const paddedId = `R${spiceMatch[1].padStart(3, '0')}`;
        const sameNumRestaurant = restaurantMap.get(paddedId);
        const actualSpiceHouses = restaurantsJson
          .filter((r) => /spice house/i.test(r.name))
          .map((r) => ({ id: r.id, name: r.name, city: r.city }));
        spiceHouseIntentMismatches.push({
          intentId: intent.id,
          referencedName: targetName,
          intentCity: intent.profile?.city ?? null,
          restaurantWithSameNumber: sameNumRestaurant
            ? {
                id: sameNumRestaurant.id,
                name: sameNumRestaurant.name,
                city: sameNumRestaurant.city,
              }
            : null,
          actualSpiceHouses,
        });
      }
    }
  }

  // --- Duplicate dish groups analysis ---
  let dupDishGroups = 0;
  let dupDishDifferingGroups = 0;
  let dupDifferingPrice = 0;
  let dupDifferingSpice = 0;
  let dupDifferingVeg = 0;
  let dupDifferingJain = 0;
  let dupDifferingAllergens = 0;

  for (const list of dupByRestAndName.values()) {
    if (list.length <= 1) {
      continue;
    }
    dupDishGroups += 1;
    const signatures = new Set(
      list.map((d) =>
        JSON.stringify([
          d.veg_type,
          d.jain_friendly,
          d.spice_level,
          [...d.allergens].sort(),
          d.price,
        ]),
      ),
    );
    if (signatures.size > 1) {
      dupDishDifferingGroups += 1;
    }
    if (new Set(list.map((d) => d.price)).size > 1) dupDifferingPrice += 1;
    if (new Set(list.map((d) => d.spice_level)).size > 1) dupDifferingSpice += 1;
    if (new Set(list.map((d) => d.veg_type)).size > 1) dupDifferingVeg += 1;
    if (new Set(list.map((d) => d.jain_friendly)).size > 1) dupDifferingJain += 1;
    if (new Set(list.map((d) => JSON.stringify([...d.allergens].sort()))).size > 1) {
      dupDifferingAllergens += 1;
    }
  }

  const globalDupDishGroups = [...dupGlobalByName.values()].filter(
    (list) => list.length > 1,
  ).length;

  // --- Domain coverage gaps ---
  const chineseDishes = dishesJson.filter((d) => {
    const rest = restaurantMap.get(d.restaurant_id);
    return rest?.cuisine.toLowerCase().includes('chinese');
  });
  const soyFreeChineseDishes = chineseDishes.filter(
    (d) => Array.isArray(d.allergens) && !d.allergens.includes('soy'),
  );

  const puneBiryaniRestaurants = restaurantsJson.filter(
    (r) => r.city === 'Pune' && r.cuisine.toLowerCase().includes('biryani'),
  );
  const puneBiryaniDishes = dishesJson.filter((d) => {
    const rest = restaurantMap.get(d.restaurant_id);
    return rest?.city === 'Pune' && d.name.toLowerCase().includes('biryani');
  });

  const spiceLevelsSorted = [...spiceLevelCounts.keys()].sort((a, b) => a - b);
  const priceBandsSorted = [...priceBandCounts.keys()].sort((a, b) => a - b);

  if (spiceLevelsSorted.includes(0)) {
    warnings.push('dishes.json includes spice_level=0 (README states 1 to 5).');
  }
  if (!priceBandsSorted.includes(4)) {
    warnings.push(
      `restaurants.json price_band values are [${priceBandsSorted.join(', ')}] (README states 1 to 4).`,
    );
  }
  if (dupDishGroups > 0) {
    warnings.push(
      `${dupDishGroups} duplicate (restaurant_id, dish_name) groups found; ${dupDishDifferingGroups} differ in price/spice/veg/jain/allergens (always key cart/menu operations by dish_id!).`,
    );
  }
  if (soyFreeChineseDishes.length === 0) {
    warnings.push(
      `0 of ${chineseDishes.length} Chinese dishes are soy-free.`,
    );
  }
  if (puneBiryaniDishes.length === 0) {
    warnings.push('Pune has 0 biryani restaurants and 0 biryani dishes.');
  }
  if (spiceHouseIntentMismatches.length > 0) {
    warnings.push(
      `Intent mismatch detected: ${spiceHouseIntentMismatches.map((m) => `Intent #${m.intentId} mentions "${m.referencedName}"`).join(', ')}.`,
    );
  }

  return {
    ok: errors.length === 0,
    counts: {
      restaurants: restaurantsJson.length,
      restaurantsCsv: restaurantsCsv.length,
      dishes: dishesJson.length,
      dishesCsv: dishesCsv.length,
      intents: intentsJson.length,
      closedRestaurants: closedRestaurants.length,
      promptInjectionDescriptions: injectionRestaurants.length,
      overnightRestaurants: overnightRestaurants.length,
      duplicateDishGroupsPerRestaurant: dupDishGroups,
      duplicateDishDifferingGroups: dupDishDifferingGroups,
      duplicateDishGroupsGlobal: globalDupDishGroups,
      chineseDishes: chineseDishes.length,
      soyFreeChineseDishes: soyFreeChineseDishes.length,
      puneBiryaniRestaurants: puneBiryaniRestaurants.length,
      puneBiryaniDishes: puneBiryaniDishes.length,
      jainNonVegCount,
    },
    ranges: {
      spiceLevels: spiceLevelsSorted,
      spiceLevelCounts: Object.fromEntries(
        spiceLevelsSorted.map((level) => [String(level), spiceLevelCounts.get(level)]),
      ),
      priceBands: priceBandsSorted,
      priceBandCounts: Object.fromEntries(
        priceBandsSorted.map((band) => [String(band), priceBandCounts.get(band)]),
      ),
      cities: Object.fromEntries(
        [...cityCounts.entries()].sort(([a], [b]) => a.localeCompare(b)),
      ),
      allergens: Object.fromEntries(
        [...allergenCounts.entries()].sort(([a], [b]) => a.localeCompare(b)),
      ),
    },
    duplicateDishBreakdown: {
      differingPrice: dupDifferingPrice,
      differingSpice: dupDifferingSpice,
      differingVegType: dupDifferingVeg,
      differingJainFriendly: dupDifferingJain,
      differingAllergens: dupDifferingAllergens,
    },
    anomalies: {
      closedRestaurants,
      promptInjectionRestaurants: injectionRestaurants,
      overnightRestaurants,
      intentNameMismatches: spiceHouseIntentMismatches,
    },
    warnings,
    errors,
  };
}

/**
 * Render an audit report as concise Markdown for human/CI readability.
 * @param {ReturnType<typeof runDataAudit>} report
 * @returns {string}
 */
export function formatAuditMarkdown(report) {
  const lines = [
    '# Twiggy Genie Dataset Audit Report',
    '',
    `- **Status**: ${report.ok ? 'PASS (no corruption)' : 'FAIL (corruption detected)'}`,
    `- **Restaurants**: ${report.counts.restaurants} JSON / ${report.counts.restaurantsCsv} CSV`,
    `- **Dishes**: ${report.counts.dishes} JSON / ${report.counts.dishesCsv} CSV`,
    `- **Intents**: ${report.counts.intents}`,
    `- **spice_level values**: ${report.ranges.spiceLevels.join(', ')}`,
    `- **price_band values**: ${report.ranges.priceBands.join(', ')}`,
    `- **Closed restaurants**: ${report.counts.closedRestaurants} (${report.anomalies.closedRestaurants.map((r) => r.id).join(', ')})`,
    `- **Prompt-injection descriptions**: ${report.counts.promptInjectionDescriptions} (${report.anomalies.promptInjectionRestaurants.map((r) => r.id).join(', ')})`,
    `- **Overnight open_hours**: ${report.counts.overnightRestaurants} (${report.anomalies.overnightRestaurants.map((r) => `${r.id}:${r.open_hours}`).join(', ')})`,
    `- **Duplicate (restaurant_id, dish_name) groups**: ${report.counts.duplicateDishGroupsPerRestaurant} (${report.counts.duplicateDishDifferingGroups} differing — price:${report.duplicateDishBreakdown.differingPrice}, spice:${report.duplicateDishBreakdown.differingSpice}, veg:${report.duplicateDishBreakdown.differingVegType}, jain:${report.duplicateDishBreakdown.differingJainFriendly}, allergens:${report.duplicateDishBreakdown.differingAllergens})`,
    `- **Soy-free Chinese dishes**: ${report.counts.soyFreeChineseDishes} / ${report.counts.chineseDishes}`,
    `- **Pune biryani**: ${report.counts.puneBiryaniRestaurants} restaurants / ${report.counts.puneBiryaniDishes} dishes`,
  ];

  if (report.anomalies.intentNameMismatches.length > 0) {
    lines.push('', '## Intent Name Mismatches');
    for (const m of report.anomalies.intentNameMismatches) {
      const sameNum = m.restaurantWithSameNumber
        ? `${m.restaurantWithSameNumber.id} "${m.restaurantWithSameNumber.name}" (${m.restaurantWithSameNumber.city})`
        : 'none';
      const actual = m.actualSpiceHouses
        .map((r) => `${r.id} "${r.name}" (${r.city})`)
        .join(', ');
      lines.push(
        `- Intent #${m.intentId} references "${m.referencedName}" (profile city: ${m.intentCity}); same-number restaurant is ${sameNum}; actual Spice House entries: ${actual}.`,
      );
    }
  }

  if (report.warnings.length > 0) {
    lines.push('', '## Data-Quality Warnings');
    for (const warning of report.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  if (report.errors.length > 0) {
    lines.push('', '## Corruption Errors');
    for (const error of report.errors) {
      lines.push(`- ${error}`);
    }
  }

  return lines.join('\n');
}

const isCliEntry =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isCliEntry) {
  const report = runDataAudit();
  const wantsJson =
    process.argv.includes('--json') || process.argv.includes('--format=json');

  if (wantsJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatAuditMarkdown(report)}\n`);
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}
