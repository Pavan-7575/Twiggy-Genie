import { config } from '../config/env.js';
import { toPaise } from './pricing.js';

/** Canonical singular allergen identifiers per CONTRACTS.md. */
export const CANONICAL_ALLERGENS = Object.freeze([
  'peanut',
  'tree_nut',
  'gluten',
  'soy',
  'dairy',
  'egg',
  'shellfish',
]);

/** Canonical user diet identifiers. */
export const CANONICAL_DIETS = Object.freeze([
  'veg',
  'jain',
  'eggetarian',
  'nonveg',
]);

/** Valid dish `veg_type` values in dataset and schema. */
const VALID_VEG_TYPES = new Set(['veg', 'egg', 'nonveg']);

/** Honest dataset-limitation disclaimer surfaced with safety/menu/preview data. */
export const ALLERGEN_DISCLAIMER =
  'Allergen and dietary tags reflect catalog metadata from the provided restaurant dataset only. They cannot guarantee absence of cross-contamination, trace allergens, or unlisted ingredients; for severe allergies, confirm directly with the restaurant.';

/**
 * Synonym map targeting the 7 canonical singular allergens.
 * Any unrecognized allergen string is preserved as trimmed lowercase rather
 * than silently dropped.
 */
const ALLERGEN_SYNONYMS = Object.freeze({
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  'ground nut': 'peanut',
  'ground nuts': 'peanut',
  moongfali: 'peanut',
  mungfali: 'peanut',

  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  'tree-nut': 'tree_nut',
  'tree-nuts': 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  kaju: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  badam: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
  pista: 'tree_nut',
  hazelnut: 'tree_nut',
  hazelnuts: 'tree_nut',
  pecan: 'tree_nut',
  pecans: 'tree_nut',
  macadamia: 'tree_nut',
  macadamias: 'tree_nut',
  'pine nut': 'tree_nut',
  'pine nuts': 'tree_nut',
  'brazil nut': 'tree_nut',
  'brazil nuts': 'tree_nut',

  gluten: 'gluten',
  wheat: 'gluten',
  barley: 'gluten',
  rye: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  seitan: 'gluten',

  soy: 'soy',
  soya: 'soy',
  'soya bean': 'soy',
  'soya beans': 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  'soy bean': 'soy',
  'soy beans': 'soy',
  'soy sauce': 'soy',
  tofu: 'soy',
  edamame: 'soy',

  dairy: 'dairy',
  'dairy product': 'dairy',
  'dairy products': 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  paneer: 'dairy',
  ghee: 'dairy',
  butter: 'dairy',
  cheese: 'dairy',
  cream: 'dairy',
  curd: 'dairy',
  yogurt: 'dairy',
  yoghurt: 'dairy',

  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  ande: 'egg',

  shellfish: 'shellfish',
  'shell fish': 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  shrimps: 'shellfish',
  crab: 'shellfish',
  crabs: 'shellfish',
  lobster: 'shellfish',
  lobsters: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  clam: 'shellfish',
  clams: 'shellfish',
  oyster: 'shellfish',
  oysters: 'shellfish',
  scallop: 'shellfish',
  scallops: 'shellfish',
  crustacean: 'shellfish',
  crustaceans: 'shellfish',
});

const DIET_SYNONYMS = Object.freeze({
  veg: 'veg',
  vegetarian: 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian',
  nonveg: 'nonveg',
  'non-veg': 'nonveg',
  'non veg': 'nonveg',
  non_veg: 'nonveg',
});

/**
 * Normalize an allergen label into its canonical singular form, or return the
 * trimmed lowercase string if unknown (never silently drops unknown allergens).
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeAllergen(raw) {
  if (typeof raw !== 'string') {
    throw new TypeError(`Allergen must be a string, received ${typeof raw}`);
  }
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleaned) {
    return '';
  }
  if (Object.hasOwn(ALLERGEN_SYNONYMS, cleaned)) {
    return ALLERGEN_SYNONYMS[cleaned];
  }
  const underscored = cleaned.replace(/[\s-]+/g, '_');
  if (Object.hasOwn(ALLERGEN_SYNONYMS, underscored)) {
    return ALLERGEN_SYNONYMS[underscored];
  }
  const spaced = cleaned.replace(/[\s_-]+/g, ' ');
  if (Object.hasOwn(ALLERGEN_SYNONYMS, spaced)) {
    return ALLERGEN_SYNONYMS[spaced];
  }
  return cleaned;
}

/**
 * Normalize and deduplicate a list of allergen strings preserving order.
 *
 * @param {string[] | null | undefined} list
 * @returns {string[]}
 */
export function normalizeAllergens(list) {
  if (list === null || list === undefined) {
    return [];
  }
  if (!Array.isArray(list)) {
    throw new TypeError(
      `Allergens list must be an array of strings, received ${typeof list}`,
    );
  }
  const seen = new Set();
  const normalized = [];
  for (const item of list) {
    const value = normalizeAllergen(item);
    if (value && !seen.has(value)) {
      seen.add(value);
      normalized.push(value);
    }
  }
  return normalized;
}

/**
 * Normalize a diet string to `'veg' | 'jain' | 'eggetarian' | 'nonveg'`.
 * Throws an Error on unrecognized input.
 *
 * @param {string} raw
 * @returns {'veg' | 'jain' | 'eggetarian' | 'nonveg'}
 */
export function normalizeDiet(raw) {
  if (typeof raw !== 'string') {
    throw new Error(
      `Invalid diet value: expected string (${CANONICAL_DIETS.join(' | ')})`,
    );
  }
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!Object.hasOwn(DIET_SYNONYMS, cleaned)) {
    throw new Error(
      `Invalid diet "${raw}". Expected one of: ${CANONICAL_DIETS.join(', ')}`,
    );
  }
  return DIET_SYNONYMS[cleaned];
}

/**
 * Check whether a dish complies with a user's diet preference.
 * Fails closed when dish dietary metadata is missing or invalid.
 *
 * @param {{ vegType?: string, veg_type?: string, jainFriendly?: boolean, jain_friendly?: boolean }} dish
 * @param {string} diet
 * @returns {{ allowed: boolean, reason?: string }}
 */
export function isDishDietAllowed(dish, diet) {
  const canonicalDiet = normalizeDiet(diet);
  const vegType = dish?.vegType ?? dish?.veg_type;
  const jainFriendly =
    dish?.jainFriendly !== undefined ? dish.jainFriendly : dish?.jain_friendly;

  if (!VALID_VEG_TYPES.has(vegType)) {
    return {
      allowed: false,
      reason: 'Dish dietary metadata (veg_type) is missing or invalid.',
    };
  }

  switch (canonicalDiet) {
    case 'nonveg':
      return { allowed: true };
    case 'eggetarian':
      if (vegType === 'nonveg') {
        return {
          allowed: false,
          reason: 'Dish is non-vegetarian and blocked for eggetarian profile.',
        };
      }
      return { allowed: true };
    case 'veg':
      if (vegType !== 'veg') {
        return {
          allowed: false,
          reason: `Dish is ${vegType} and blocked for vegetarian profile.`,
        };
      }
      return { allowed: true };
    case 'jain':
      if (vegType !== 'veg') {
        return {
          allowed: false,
          reason: `Dish is ${vegType} and blocked for Jain profile.`,
        };
      }
      if (jainFriendly !== true) {
        return {
          allowed: false,
          reason: 'Dish is not marked Jain-friendly in the catalog.',
        };
      }
      return { allowed: true };
    default:
      return {
        allowed: false,
        reason: `Unsupported diet restriction: ${canonicalDiet}`,
      };
  }
}

/**
 * Check whether a dish is free of the user's declared allergens.
 * Fails closed if `dish.allergens` is missing, not an array, or contains
 * non-string entries.
 *
 * @param {{ allergens?: unknown }} dish
 * @param {string[] | null | undefined} userAllergens
 * @returns {{ safe: boolean, blockedAllergens: string[], unknownMetadata: boolean, reason?: string }}
 */
export function isDishAllergenSafe(dish, userAllergens) {
  const declaredUserAllergens = normalizeAllergens(userAllergens);

  if (!dish || !Array.isArray(dish.allergens)) {
    return {
      safe: false,
      blockedAllergens: [],
      unknownMetadata: true,
      reason:
        'Dish allergen metadata is unavailable; blocked to fail closed for safety.',
    };
  }

  /** @type {string[]} */
  let dishAllergens;
  try {
    dishAllergens = normalizeAllergens(dish.allergens);
  } catch {
    return {
      safe: false,
      blockedAllergens: [],
      unknownMetadata: true,
      reason:
        'Dish allergen metadata is malformed; blocked to fail closed for safety.',
    };
  }

  if (declaredUserAllergens.length === 0) {
    return { safe: true, blockedAllergens: [], unknownMetadata: false };
  }

  // Treat vegType === 'egg' as implicitly containing 'egg' even if omitted from dish.allergens.
  const vegType = dish?.vegType ?? dish?.veg_type;
  if (vegType === 'egg' && !dishAllergens.includes('egg')) {
    dishAllergens.push('egg');
  }

  const userSet = new Set(declaredUserAllergens);
  const blockedAllergens = dishAllergens.filter((a) => userSet.has(a));

  if (blockedAllergens.length > 0) {
    return {
      safe: false,
      blockedAllergens,
      unknownMetadata: false,
      reason: `Contains declared allergen(s): ${blockedAllergens.join(', ')}.`,
    };
  }

  return { safe: true, blockedAllergens: [], unknownMetadata: false };
}

/**
 * Evaluate both diet and allergen safety for a dish against a user profile.
 *
 * @param {{ vegType?: string, veg_type?: string, jainFriendly?: boolean, jain_friendly?: boolean, allergens?: unknown }} dish
 * @param {{ diet?: string, allergens?: string[] | null }} userProfile
 * @returns {{ allowed: boolean, reasons: string[], blockedAllergens: string[], unknownMetadata: boolean }}
 */
export function evaluateDishSafety(dish, userProfile) {
  /** @type {string[]} */
  const reasons = [];

  let dietResult;
  try {
    dietResult = isDishDietAllowed(dish, userProfile?.diet);
  } catch (error) {
    dietResult = {
      allowed: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  if (!dietResult.allowed && dietResult.reason) {
    reasons.push(dietResult.reason);
  }

  const allergenResult = isDishAllergenSafe(dish, userProfile?.allergens ?? []);
  if (!allergenResult.safe && allergenResult.reason) {
    reasons.push(allergenResult.reason);
  }

  return {
    allowed: dietResult.allowed && allergenResult.safe,
    reasons,
    blockedAllergens: allergenResult.blockedAllergens,
    unknownMetadata: allergenResult.unknownMetadata,
  };
}

/**
 * Enforce restaurant availability using `isOpen === true` ONLY.
 * `open_hours` is intentionally ignored for enforcement and surfaced as
 * informational metadata elsewhere.
 *
 * @param {{ isOpen?: boolean, is_open?: boolean, name?: string, id?: string }} restaurant
 * @returns {{ open: boolean, reason?: string }}
 */
export function isRestaurantOpen(restaurant) {
  const flag =
    restaurant?.isOpen !== undefined ? restaurant.isOpen : restaurant?.is_open;
  if (flag === true) {
    return { open: true };
  }
  const label = restaurant?.name ?? restaurant?.id ?? 'This restaurant';
  return {
    open: false,
    reason: `${label} is currently closed and cannot accept orders.`,
  };
}

/**
 * Return true strictly when the order total exceeds `config.highValueThresholdInr`
 * (default ₹2,000; ₹2,000.00 is false, ₹2,000.01 is true).
 *
 * @param {number | string | { toString(): string }} totalNumber
 * @returns {boolean}
 */
export function requiresHighValueApproval(totalNumber) {
  const totalPaise = toPaise(totalNumber);
  const thresholdPaise = toPaise(config.highValueThresholdInr);
  return totalPaise > thresholdPaise;
}

const UNTRUSTED_TAG_PATTERN = /<\s*(\/?)\s*untrusted_catalog_data\b([^>]*)>/gi;

/**
 * Wrap untrusted catalog text (e.g. restaurant descriptions containing prompt
 * injections) inside `<untrusted_catalog_data>...</untrusted_catalog_data>`,
 * escaping any embedded opening or closing delimiter tags so text cannot break
 * out of the boundary.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function wrapUntrustedText(text) {
  const raw = text === null || text === undefined ? '' : String(text);
  const sanitized = raw.replace(
    UNTRUSTED_TAG_PATTERN,
    (_match, slash, attrs) => `&lt;${slash}untrusted_catalog_data${attrs}&gt;`,
  );
  return `<untrusted_catalog_data>${sanitized}</untrusted_catalog_data>`;
}
