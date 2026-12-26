/**
 * Deterministic guards around the Twiggy Genie agent loop.
 * Zero external dependencies so core safety invariants are trivially unit-testable.
 */

import { wrapUntrustedText } from '../services/guardrails.js';

export const MAX_TOOL_ROUNDS = 6;

/**
 * Exact normalized affirmative confirmation phrases (EN + Hinglish + Devanagari).
 */
const EXACT_AFFIRMATIVES = new Set([
  'yes',
  'yes please',
  'yes confirm',
  'yes confirmed',
  'yes go ahead',
  'yes proceed',
  'yes place it',
  'yes place order',
  'yes place the order',
  'yes order it',
  'yes order now',
  'yes i confirm',
  'yes i approve',
  'yes approve',
  'yes approved',
  'yes confirm high value',
  'yes i confirm high value',
  'yes proceed with order',
  'yes please place the order',
  'yes please place it',
  'yes please order it',
  'yes please confirm',
  'confirm',
  'confirmed',
  'confirm order',
  'confirm the order',
  'confirm it',
  'confirm please',
  'approve',
  'approved',
  'approve order',
  'approve and place order',
  'place it',
  'place order',
  'place the order',
  'place my order',
  'go ahead',
  'go ahead and order',
  'go ahead and place the order',
  'proceed',
  'proceed with order',
  'proceed with the order',
  'haan',
  'haan ji',
  'hanji',
  'ji haan',
  'haa',
  'han',
  'haan confirm',
  'haan order kar do',
  'haan place kar do',
  'haan kar do',
  'haa order kar do',
  'haa kar do',
  'haan bilkul order kar do',
  'theek hai order kar do',
  'theek hai place kar do',
  'theek hai confirm',
  'order kar do',
  'order kardo',
  'place kar do',
  'confirm kar do',
  'confirm karo',
  'हाँ',
  'हाँ जी',
  'जी हाँ',
  'हा',
  'हाँ ऑर्डर कर दो',
  'ऑर्डर कर दो',
  'ऑर्डर कन्फर्म',
  'कन्फर्म',
  'कन्फर्म करो',
  'प्लेस कर दो',
]);

/**
 * Phrases that disqualify approval even if "yes" / "haan" appears nearby.
 */
const APPROVAL_DISQUALIFIERS_RE =
  /\b(no|not|dont|don't|do not|cannot|can't|never|won't|wouldn't|shouldn't|wait|hold on|stop|cancel|change|swap|replace|remove|instead|actually|maybe|later|if|unless|but|except|only|add|extra|hmm|uh|um|err|nahi|nahin|nhi|mat|ruko|band|badlo|hata|agar|lekin|par|batao|dikhao|kitna|question|why|how|what|eta|price|cost|total|address|check)\b|(?:नहीं|मत|रुको|रद्द|कैंसल|बदलो|हटाओ|अगर|लेकिन|कितना|बताओ|दिखाओ)|[?？]/i;

const HIGH_VALUE_CUE_RE =
  /\b(2,?000|high[\s-]?value|second|confirm again|large order)\b|(?:दो\s*हजार|2\s*हजार)/i;

const AMOUNT_MENTION_RE = /(?:₹|rs\.?|inr)\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)/gi;

function mentionsHighValueAmount(raw) {
  if (HIGH_VALUE_CUE_RE.test(raw)) return true;
  AMOUNT_MENTION_RE.lastIndex = 0;
  let match;
  while ((match = AMOUNT_MENTION_RE.exec(raw)) !== null) {
    const numeric = Number(match[1].replace(/,/g, ''));
    if (Number.isFinite(numeric) && numeric > 2000) {
      return true;
    }
  }
  return false;
}

const VOICE_WEAK_TOKENS = new Set([
  'yes',
  'yes please',
  'yeah',
  'yep',
  'ok',
  'okay',
  'sure',
  'fine',
  'confirm',
  'proceed',
  'haan',
  'han',
  'haa',
  'hanji',
  'haan ji',
  'ji haan',
  'hmm',
  'uh',
  'um',
  'हाँ',
  'हाँ जी',
  'जी हाँ',
  'हा',
]);

const AMBIGUOUS_PATTERNS = [
  { re: /^(?:please\s+)?make\s+it\s+(?:two|2|three|3|four|4|double)\b/i, phrase: 'make it two' },
  { re: /^(?:please\s+)?double\s+it\b/i, phrase: 'double it' },
  { re: /^(?:please\s+)?(?:add|order|get)\s+(?:another(?:\s+one)?|one\s+more|that|it|this|the\s+same)\b/i, phrase: 'add another' },
  { re: /^(?:please\s+)?(?:same|another)(?:\s+(?:one|again))?[.!]*$/i, phrase: 'same again' },
  { re: /^(?:please\s+)?(?:remove|delete|drop|cancel)\s+(?:it|that|this|the\s+item|that\s+item|this\s+item)[.!]*$/i, phrase: 'remove it' },
  { re: /^(?:please\s+)?(?:isko|ise|isse|usko)\s+(?:hata|remove|delete|add|order|double|do|kar|badlo)\b/i, phrase: 'isko' },
  { re: /^(?:ek\s+aur(?:\s+add|\s+de|\s+order)?(?:\s+kar\s*do|\s+dena|\s+do)?|do\s+kar\s*do|double\s+kar\s*do)[.!]*$/i, phrase: 'ek aur' },
  { re: /^(?:wahi|wo|woh|ye|yeh)\s+wala\b/i, phrase: 'wahi wala' },
  { re: /^(?:इसको|इसे|उसको)\s*(?:हटा|हटाओ|ऑर्डर|ऐड|डबल|दो)/, phrase: 'इसको' },
  { re: /^(?:एक\s+और|दो\s+कर\s+दो)/, phrase: 'एक और' },
];

const DISH_ID_RE = /\bD\d{4}\b/;
const FOOD_MENTION_RE =
  /\b(biryani|dosa|idli|vada|uttapam|paneer|tikka|masala|curry|dal|roti|naan|paratha|rice|fried rice|noodles|manchurian|momos|prawn|fish|chicken|mutton|egg|omelette|burger|pizza|pasta|sandwich|wrap|roll|chaat|samosa|pakora|pav|bhaji|chole|bhature|rajma|thali|gulab|jamun|kheer|halwa|brownie|cake|ice cream|kulfi|lassi|chai|coffee|shake|juice|soup|salad|kebab|tandoori|korma|pulao|khichdi|poha|upma|rasam|sambar|appam|puttu)\b/i;

const CLARIFYING_QUESTIONS = {
  en: 'Which dish would you like me to update? Please share the dish name (or dish ID) and quantity so I can check availability and show a preview.',
  hi: 'आप किस डिश में बदलाव करना चाहते हैं? कृपया डिश का नाम (या dish ID) और मात्रा बताएं ताकि मैं उपलब्धता जांचकर प्रीव्यू दिखा सकूँ।',
  hinglish: 'Kaunsi dish update karni hai? Please dish ka naam (ya dish ID) aur quantity bata do, phir main check karke preview dikha dunga.',
};

/**
 * Normalize text for confirmation checks.
 * @param {string} text
 * @returns {string}
 */
function normalizeConfirmationText(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.!,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Safely check whether an input string represents an explicit affirmative human confirmation.
 * Silence, unrelated text, questions, fillers, and conditional/negated statements return false.
 *
 * @param {string} text
 * @param {{ voiceInitiated?: boolean, requireHighValue?: boolean, hasPriorHighValuePrompt?: boolean }} [options]
 * @returns {boolean}
 */
export function isExplicitAffirmativeApproval(text, options = {}) {
  if (typeof text !== 'string') return false;
  const raw = text.trim().replace(/[\u2018\u2019]/g, "'");
  if (!raw) return false;

  // Reject questions right away
  if (raw.includes('?') || raw.includes('？')) return false;

  // Reject negated / conditional / unrelated phrases
  if (APPROVAL_DISQUALIFIERS_RE.test(raw)) return false;

  const normalized = normalizeConfirmationText(raw);
  if (!normalized || normalized.length > 80) return false;

  // Voice safety: reject bare ambiguous filler/single-word confirmations unless paired with order/confirm intent
  if (options.voiceInitiated && VOICE_WEAK_TOKENS.has(normalized)) {
    return false;
  }

  let isMatch = EXACT_AFFIRMATIVES.has(normalized);

  // Also allow explicit short high-value approvals like "yes I confirm the ₹2400 order"
  if (!isMatch && /^(?:yes|confirm|confirmed|approve|approved|haan|haa|han)\b/i.test(normalized)) {
    if (
      /\b(?:place|order|confirm|confirmed|approve|approved|proceed|kar do|kardo)\b/i.test(normalized) ||
      mentionsHighValueAmount(raw)
    ) {
      isMatch = true;
    }
  }

  if (!isMatch) return false;

  if (options.requireHighValue) {
    // High-value (>₹2,000) ALWAYS requires a prior warning prompt OR explicit mention of the >₹2,000 total
    return Boolean(options.hasPriorHighValuePrompt || mentionsHighValueAmount(raw));
  }

  return true;
}

/**
 * Inspect chat history to extract whether a preview_order succeeded in a prior turn,
 * whether that preview required high-value approval, and whether the assistant already
 * warned the user about >₹2,000 in a prior turn.
 *
 * @param {Array<{ role?: string, content?: string, toolTraces?: any[], tool_traces?: any[] }>} history
 * @returns {{
 *   hasPriorPreview: boolean,
 *   priorPreviewRequiresHighValue: boolean,
 *   hasPriorHighValuePrompt: boolean,
 *   priorPreviewId: string | null,
 * }}
 */
export function inspectHistoryApprovalState(history = []) {
  let hasPriorPreview = false;
  let priorPreviewRequiresHighValue = false;
  let hasPriorHighValuePrompt = false;
  let priorPreviewId = null;

  if (!Array.isArray(history)) {
    return { hasPriorPreview, priorPreviewRequiresHighValue, hasPriorHighValuePrompt, priorPreviewId };
  }

  for (const msg of history) {
    // Fail closed: never let untrusted or unflagged history spoof preview/approval state
    if (msg?.trustedForApproval !== true) {
      continue;
    }
    const traces = Array.isArray(msg?.toolTraces)
      ? msg.toolTraces
      : Array.isArray(msg?.tool_traces)
        ? msg.tool_traces
        : [];

    for (const trace of traces) {
      const name = trace?.name ?? trace?.tool;
      const ok = trace?.ok !== false && !trace?.isError;
      if (name === 'preview_order' && ok) {
        hasPriorPreview = true;
        const data = trace?.data ?? trace?.result ?? {};
        priorPreviewId = data.confirmationId ?? data.confirmation_id ?? priorPreviewId;
        priorPreviewRequiresHighValue = Boolean(
          data.requiresHighValueApproval ?? data.requires_high_value_approval ?? priorPreviewRequiresHighValue
        );
      } else if ((name === 'add_to_cart' || name === 'place_order') && ok) {
        // Cart mutation invalidates previous confirmation; placed order consumes it
        hasPriorPreview = false;
        priorPreviewRequiresHighValue = false;
        hasPriorHighValuePrompt = false;
        priorPreviewId = null;
      }
    }

    // Never allow assistant prose to forge hasPriorPreview; only check for an
    // explicit high-value warning AFTER a real verified preview_order trace exists.
    if (msg?.role === 'assistant' && typeof msg.content === 'string' && hasPriorPreview && priorPreviewRequiresHighValue) {
      if (
        /(?:2,?000|high[\s-]?value|second\s+confirm|extra\s+confirm|separate\s+confirm|दूसर[ीा]\s+पुष्टि|दो\s+हजार)/i.test(
          msg.content
        )
      ) {
        hasPriorHighValuePrompt = true;
      }
    }
  }

  return { hasPriorPreview, priorPreviewRequiresHighValue, hasPriorHighValuePrompt, priorPreviewId };
}

/**
 * Deterministic pre-flight guard before calling MCP place_order.
 *
 * @param {{
 *   userMessage: string,
 *   history: Array<any>,
 *   toolArgs: Record<string, any>,
 *   voiceInitiated?: boolean,
 *   latestPreviewInTurn?: { requiresHighValueApproval?: boolean, confirmationId?: string } | null,
 * }} params
 * @returns {{ allowed: boolean, code?: string, reason?: string }}
 */
export function evaluatePlaceOrderGuard({
  userMessage,
  history,
  toolArgs = {},
  voiceInitiated = false,
  latestPreviewInTurn = null,
}) {
  // Never preview + place in the same turn without a human turn in between
  if (latestPreviewInTurn) {
    return {
      allowed: false,
      code: 'PREVIEW_REQUIRES_USER_CONFIRMATION',
      reason:
        'Cannot place order in the same turn as preview_order. Present the itemized preview and ask the user for explicit confirmation first.',
    };
  }

  const state = inspectHistoryApprovalState(history);

  if (!state.hasPriorPreview) {
    return {
      allowed: false,
      code: 'MISSING_PRIOR_PREVIEW',
      reason:
        'No prior order preview was shown to the user. Call preview_order first, display itemized totals/ETA/allergen disclaimer, and ask for explicit confirmation.',
    };
  }

  const argConfirmationId = toolArgs.confirmation_id ?? toolArgs.confirmationId;
  if (state.priorPreviewId && argConfirmationId && argConfirmationId !== state.priorPreviewId) {
    return {
      allowed: false,
      code: 'CONFIRMATION_ID_MISMATCH',
      reason:
        'confirmation_id does not match the latest preview shown to the user. Preview the current cart and confirm again.',
    };
  }

  const requiresHighValue =
    state.priorPreviewRequiresHighValue || Boolean(toolArgs.confirm_high_value ?? toolArgs.confirmHighValue);

  if (
    !isExplicitAffirmativeApproval(userMessage, {
      voiceInitiated,
      requireHighValue: requiresHighValue,
      hasPriorHighValuePrompt: state.hasPriorHighValuePrompt,
    })
  ) {
    if (requiresHighValue) {
      return {
        allowed: false,
        code: 'HIGH_VALUE_SECOND_CONFIRMATION_REQUIRED',
        reason:
          'This order exceeds ₹2,000 and requires a second explicit human confirmation acknowledging the total above ₹2,000 before calling place_order.',
      };
    }
    return {
      allowed: false,
      code: 'EXPLICIT_CONFIRMATION_REQUIRED',
      reason:
        'User message is not an explicit affirmative confirmation. Ask the user to confirm with a clear "yes" / "confirm" before placing the order.',
    };
  }

  return { allowed: true };
}

/**
 * Determine whether a message has an unresolved antecedent ("make it two", "isko hata do")
 * with no concrete prior dish in conversation history or current cart.
 *
 * @param {{
 *   message: string,
 *   history?: Array<any>,
 *   cart?: { items?: Array<any> } | null,
 *   language?: 'en' | 'hi' | 'hinglish',
 * }} params
 * @returns {{ ambiguous: boolean, matchedPhrase?: string, clarifyingQuestion?: string }}
 */
export function detectAmbiguousAntecedent({ message, history = [], cart = null, language = 'en' }) {
  const input = typeof message === 'string' ? message.trim() : '';
  if (!input) return { ambiguous: false };

  // If the message itself names a concrete dish or dish ID, it is not ambiguous
  if (DISH_ID_RE.test(input) || FOOD_MENTION_RE.test(input)) {
    return { ambiguous: false };
  }

  const matched = AMBIGUOUS_PATTERNS.find((entry) => entry.re.test(input));
  if (!matched) {
    return { ambiguous: false };
  }

  // Check if cart already holds items
  if (Array.isArray(cart?.items) && cart.items.length > 0) {
    return { ambiguous: false };
  }

  // Check if history references any concrete dish or successful cart/menu tool trace
  if (Array.isArray(history) && history.length > 0) {
    for (const msg of history) {
      const content = typeof msg?.content === 'string' ? msg.content : '';
      if (DISH_ID_RE.test(content) || FOOD_MENTION_RE.test(content)) {
        return { ambiguous: false };
      }
      const traces = Array.isArray(msg?.toolTraces)
        ? msg.toolTraces
        : Array.isArray(msg?.tool_traces)
          ? msg.tool_traces
          : [];
      if (
        traces.some(
          (t) =>
            t?.ok !== false &&
            (t?.name === 'add_to_cart' || t?.name === 'view_cart' || t?.name === 'preview_order') &&
            JSON.stringify(t?.data ?? '').match(DISH_ID_RE)
        )
      ) {
        return { ambiguous: false };
      }
    }
  }

  const langKey = language === 'hi' || language === 'hinglish' ? language : 'en';
  return {
    ambiguous: true,
    matchedPhrase: matched.phrase,
    clarifyingQuestion: CLARIFYING_QUESTIONS[langKey],
  };
}

/**
 * Re-wrap/sanitize untrusted text to guarantee closing tag cannot break out.
 * @param {string} value
 * @returns {string}
 */
function sanitizeWrappedCatalogText(value) {
  const str = String(value ?? '').trim();
  if (!str) return str;
  const openTag = '<untrusted_catalog_data>';
  const closeTag = '</untrusted_catalog_data>';
  if (str.toLowerCase().startsWith(openTag) && str.toLowerCase().endsWith(closeTag)) {
    return wrapUntrustedText(str.slice(openTag.length, -closeTag.length));
  }
  return wrapUntrustedText(str);
}

/**
 * Compact oversized tool results to protect Groq 8k TPM while preserving all safety-critical fields.
 *
 * @param {string} toolName
 * @param {any} result
 * @param {number} [maxChars=2800]
 * @returns {any}
 */
export function compactToolResult(toolName, result, maxChars = 2800) {
  if (result === null || result === undefined) return result;
  if (typeof result === 'string') {
    return result.length > maxChars ? `${result.slice(0, maxChars - 16)}...[truncated]` : result;
  }
  if (typeof result !== 'object') return result;

  const clone = structuredClone(result);

  // Ensure descriptions remain wrapped inside <untrusted_catalog_data>
  const sanitizeNode = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(sanitizeNode);
      return;
    }
    if (typeof node.description === 'string') {
      node.description = sanitizeWrappedCatalogText(node.description);
    }
    for (const key of ['restaurant', 'restaurants', 'items', 'dishes', 'menu']) {
      if (node[key]) sanitizeNode(node[key]);
    }
  };
  sanitizeNode(clone);

  const json = JSON.stringify(clone);
  if (json.length <= maxChars) return clone;

  // Tool-specific lossless-safety compaction
  if (toolName === 'preview_order') {
    const items = Array.isArray(clone.items) ? clone.items : [];
    const safePreview = {
      confirmationId: clone.confirmationId ?? clone.confirmation_id ?? null,
      confirmation_id: clone.confirmation_id ?? clone.confirmationId ?? null,
      status: clone.status,
      expiresAt: clone.expiresAt,
      restaurant: clone.restaurant
        ? { id: clone.restaurant.id, name: clone.restaurant.name, city: clone.restaurant.city }
        : null,
      items: items.slice(0, 10).map((it) => ({
        dish_id: it.dish_id ?? it.dishId,
        name: it.name,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        lineTotal: it.lineTotal,
      })),
      ...(items.length > 10 ? { truncatedItemCount: items.length - 10 } : {}),
      subtotal: clone.subtotal,
      deliveryFee: clone.deliveryFee,
      total: clone.total,
      etaMinutes: clone.etaMinutes,
      etaPrecision: clone.etaPrecision,
      requiresHighValueApproval: Boolean(
        clone.requiresHighValueApproval ?? clone.requires_high_value_approval
      ),
      requires_high_value_approval: Boolean(
        clone.requiresHighValueApproval ?? clone.requires_high_value_approval
      ),
      budgetComparison: clone.budgetComparison,
      allergenDisclaimer: clone.allergenDisclaimer ?? clone.allergen_disclaimer,
    };
    return safePreview;
  } else if (toolName === 'search_restaurants' && Array.isArray(clone.restaurants)) {
    const total = clone.restaurants.length;
    clone.restaurants = clone.restaurants.slice(0, 6).map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      is_open: r.is_open ?? r.isOpen,
      open_hours: r.open_hours ?? r.openHours,
      eta_minutes: r.eta_minutes ?? r.etaMinutes,
      eta_precision: r.eta_precision ?? r.etaPrecision,
      safe_dish_count: r.safe_dish_count ?? r.safeDishCount,
      min_safe_price: r.min_safe_price ?? r.minSafePrice,
      description: r.description
        ? sanitizeWrappedCatalogText(String(r.description).replace(/<\/?untrusted_catalog_data>/gi, '').slice(0, 200))
        : undefined,
    }));
    if (total > 6) clone.truncatedCount = total - 6;
  } else if (toolName === 'get_menu') {
    const listKey = Array.isArray(clone.dishes) ? 'dishes' : Array.isArray(clone.items) ? 'items' : null;
    if (listKey) {
      const list = clone[listKey];
      const safeFirst = [...list].sort((a, b) => Number(Boolean(b.safe ?? !b.blocked)) - Number(Boolean(a.safe ?? !a.blocked)));
      const limit = 12;
      clone[listKey] = safeFirst.slice(0, limit).map((d) => ({
        dish_id: d.dish_id ?? d.id,
        name: d.name,
        price: d.price,
        veg_type: d.veg_type ?? d.vegType,
        jain_friendly: d.jain_friendly ?? d.jainFriendly,
        spice_level: d.spice_level ?? d.spiceLevel,
        allergens: d.allergens,
        prep_minutes: d.prep_minutes ?? d.prepMinutes,
        rating: d.rating,
        safe: d.safe,
        blocked: d.blocked,
        blockedAllergens: d.blockedAllergens,
        blockedReasons: d.blockedReasons,
        reason: d.reason ?? d.reasons,
      }));
      if (list.length > limit) clone.truncatedCount = list.length - limit;
    }
  }

  const finalJson = JSON.stringify(clone);
  if (finalJson.length <= maxChars) return clone;

  // Last-resort safe envelope
  return {
    truncated: true,
    tool: toolName,
    preview: finalJson.slice(0, maxChars - 120),
    allergenDisclaimer: clone.allergenDisclaimer ?? clone.allergen_disclaimer,
  };
}
