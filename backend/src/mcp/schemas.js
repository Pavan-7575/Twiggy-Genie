import { z } from 'zod';

/**
 * Exact 8 MCP tool names required by CONTRACTS.md.
 * Do NOT add, remove, or rename any entry.
 */
export const TOOL_NAMES = Object.freeze([
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
]);

/**
 * Raw Zod shapes passed to `@modelcontextprotocol/sdk` v1 `server.registerTool`.
 * Note: identity (`userId`, `diet`, `allergens`) is intentionally absent from
 * every tool schema and comes strictly from verified Bearer token context.
 */
export const TOOL_RAW_SHAPES = Object.freeze({
  search_restaurants: {
    query: z.string().trim().max(120).optional().describe('Dish, restaurant, or cuisine noun ONLY (e.g. biryani, dosa, paneer). Do NOT put diet/spice words like veg or spicy here; use min_spice_level/max_spice_level instead. Omit if unused.'),
    cuisine: z.string().trim().max(64).optional().describe('Filter by cuisine (e.g. South Indian, Biryani, Chinese). Omit if unused.'),
    city: z.string().trim().max(64).optional().describe('City to search (defaults to the user profile city). Omit if unused.'),
    max_price: z.number().finite().positive().max(100000).optional().describe('Maximum dish price in INR.'),
    min_rating: z.number().finite().min(0).max(5).optional().describe('Minimum restaurant rating (0 to 5).'),
    max_eta: z.number().int().min(1).max(300).optional().describe('Maximum estimated delivery time in minutes.'),
    min_spice_level: z.number().int().min(0).max(5).optional().describe('Minimum spice level (0 to 5).'),
    max_spice_level: z.number().int().min(0).max(5).optional().describe('Maximum spice level (0 to 5).'),
    limit: z.number().int().min(1).max(25).optional().describe('Maximum restaurants to return (default 10, max 25).'),
  },
  get_menu: {
    restaurant_id: z.string().trim().min(1).max(64).describe('Restaurant ID (e.g. R001).'),
    max_price: z.number().finite().positive().max(100000).optional().describe('Maximum dish price in INR.'),
    min_spice_level: z.number().int().min(0).max(5).optional().describe('Minimum spice level (0 to 5).'),
    max_spice_level: z.number().int().min(0).max(5).optional().describe('Maximum spice level (0 to 5).'),
    include_blocked: z.boolean().optional().describe('Set true to include diet/allergen-blocked dishes with blocking reasons.'),
  },
  add_to_cart: {
    dish_id: z.string().trim().min(1).max(64).describe('Exact dish_id (e.g. D0001). Always use dish_id rather than dish name.'),
    quantity: z.number().int().min(0).max(50).describe('Quantity: 1..50 for mode=add, or 0..50 for mode=set (0 removes the dish).'),
    mode: z.enum(['add', 'set']).optional().default('add').describe("Use 'add' to increment or 'set' to replace exact quantity (0 removes item)."),
  },
  view_cart: {},
  preview_order: {},
  place_order: {
    confirmation_id: z.string().uuid().describe('UUID confirmation_id returned by preview_order.'),
    confirm_high_value: z.boolean().optional().default(false).describe('Must be true ONLY after explicit second user approval when order total exceeds INR 2000.'),
    idempotency_key: z.string().trim().max(128).optional().describe('Optional idempotency key to make retries safe. Omit if unused.'),
  },
  track_order: {
    order_id: z.string().uuid().describe('UUID order_id of the order to track.'),
  },
  cancel_order: {
    order_id: z.string().uuid().describe('UUID order_id to cancel (allowed only in PLACED or ACCEPTED).'),
  },
});

/**
 * Strict `ZodObject` schemas (without `.superRefine` `ZodEffects`) passed to
 * `@modelcontextprotocol/sdk` v1.32.2 `server.registerTool` so:
 * - `.shape` remains visible to `normalizeObjectSchema` / `toJsonSchemaCompat`
 * - `additionalProperties: false` is emitted in `tools/list`
 * - unknown keys (such as spoofed `userId`) are rejected instead of stripped
 */
export const TOOL_STRICT_INPUT_SCHEMAS = Object.freeze({
  search_restaurants: z.object(TOOL_RAW_SHAPES.search_restaurants).strict(),
  get_menu: z.object(TOOL_RAW_SHAPES.get_menu).strict(),
  add_to_cart: z.object(TOOL_RAW_SHAPES.add_to_cart).strict(),
  view_cart: z.object(TOOL_RAW_SHAPES.view_cart).strict(),
  preview_order: z.object(TOOL_RAW_SHAPES.preview_order).strict(),
  place_order: z.object(TOOL_RAW_SHAPES.place_order).strict(),
  track_order: z.object(TOOL_RAW_SHAPES.track_order).strict(),
  cancel_order: z.object(TOOL_RAW_SHAPES.cancel_order).strict(),
});

/**
 * Strict Zod object schemas (including cross-field refinements) validated
 * inside every tool handler as defense in depth.
 */
export const TOOL_SCHEMAS = Object.freeze({
  search_restaurants: TOOL_STRICT_INPUT_SCHEMAS.search_restaurants,
  get_menu: TOOL_STRICT_INPUT_SCHEMAS.get_menu,
  add_to_cart: TOOL_STRICT_INPUT_SCHEMAS.add_to_cart.superRefine((val, ctx) => {
    if ((val.mode ?? 'add') === 'add' && val.quantity < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quantity'],
        message: "Quantity must be at least 1 when mode is 'add'. Use mode 'set' with quantity 0 to remove an item.",
      });
    }
  }),
  view_cart: TOOL_STRICT_INPUT_SCHEMAS.view_cart,
  preview_order: TOOL_STRICT_INPUT_SCHEMAS.preview_order,
  place_order: TOOL_STRICT_INPUT_SCHEMAS.place_order,
  track_order: TOOL_STRICT_INPUT_SCHEMAS.track_order,
  cancel_order: TOOL_STRICT_INPUT_SCHEMAS.cancel_order,
});
