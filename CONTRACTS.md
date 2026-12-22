# Twiggy Genie — Frozen Module & API Contracts (v3.0)

Single source of truth for all swarm workers. Do **not** deviate from these names, paths, tool schemas, or return shapes without posting to `@all` first.

## 1. Non-Negotiable Challenge Contracts
- `POST /api/eval/token` accepts `{ diet: "veg" | "jain" | "eggetarian" | "nonveg", allergens?: string[], city: string, budget?: number }` and returns **exact shape** `{ "token": "..." }` (HTTP 201 or 200). Creates a **brand-new** isolated eval user + empty cart every call. Never routes through Clerk.
- `/mcp` Streamable HTTP (stateless: `StreamableHTTPServerTransport({ sessionIdGenerator: undefined })`), Bearer token auth supporting BOTH isolated eval tokens (`typ: "eval"`, `aud: "twiggy-mcp"`) and Clerk Core 3 session tokens — **zero fallback between them**.
- **EXACT 8 MCP tool names** (do NOT add, remove, or rename):
  1. `search_restaurants`
  2. `get_menu`
  3. `add_to_cart`
  4. `view_cart`
  5. `preview_order`
  6. `place_order`
  7. `track_order`
  8. `cancel_order`
- **Canonical allergens (SINGULAR!)**: `peanut`, `tree_nut`, `gluten`, `soy`, `dairy`, `egg`, `shellfish`.
- **Canonical diets**: `veg`, `jain`, `eggetarian`, `nonveg`. Dish `veg_type` uses `veg | egg | nonveg`.
- **Spice level**: integer `0..5` (dataset includes `0`).
- **Delivery fee**: `₹0` (from `config.deliveryFeeInr`).
- **High-value threshold**: `> ₹2000` (from `config.highValueThresholdInr`).
- **`open_hours` rule**: Enforce `is_open === true` ONLY; return `open_hours` as informational metadata.
- **No fabricated data**: Use only `data/restaurants.json` (120) and `data/dishes.json` (3,000). Never invent ingredients, stock flags, descriptions, or allergy-free/cross-contamination guarantees.
- **Time-of-day Bonus**: Pure IST clock suggestions (no external Open-Meteo API dependency required!).

## 2. Database Models (Prisma 7, `prisma/schema.prisma`, table names snake_case via `@@map`)
- `User` (`users`): `id` (UUID PK), `clerkUserId` (`clerk_user_id`, unique nullable), `email` (unique nullable), `isEvalUser` (`is_eval_user`), `city`, `address` (nullable), `latitude` (Float nullable), `longitude` (Float nullable), `diet` (enum `Diet`: `veg | jain | eggetarian | nonveg`), `allergens` (String[]), `defaultBudget` (`default_budget`, Decimal nullable), `createdAt`, `updatedAt`.
- `Restaurant` (`restaurants`): `id` (String PK, e.g. `R001`), `name`, `city`, `cuisine`, `description`, `lat` (Float), `lng` (Float), `rating` (Float), `openHours` (`open_hours`), `isOpen` (`is_open`), `priceBand` (`price_band` Int).
- `Dish` (`dishes`): `id` (String PK, e.g. `D0001`), `restaurantId` (`restaurant_id` FK), `name`, `vegType` (`veg_type` enum `VegType`: `veg | egg | nonveg`), `jainFriendly` (`jain_friendly` Boolean), `spiceLevel` (`spice_level` Int 0..5), `allergens` (String[]), `price` (Decimal(10,2)), `prepMinutes` (`prep_minutes` Int), `rating` (Float).
- `Cart` (`carts`): `id` (UUID PK), `userId` (`user_id` unique FK), `restaurantId` (`restaurant_id` nullable FK), `version` (Int default 1), `updatedAt`.
- `CartItem` (`cart_items`): `id` (UUID PK), `cartId` (`cart_id` FK), `dishId` (`dish_id` FK), `quantity` (Int), `@@unique([cartId, dishId])`.
- `OrderConfirmation` (`order_confirmations`): `id` (UUID PK), `userId` (`user_id` FK), `cartId` (`cart_id` FK), `cartHash` (`cart_hash`), `subtotal` (Decimal(10,2)), `deliveryFee` (`delivery_fee` Decimal(10,2)), `approvedTotal` (`approved_total` Decimal(10,2)), `requiresHighValueApproval` (`requires_high_value_approval` Boolean), `highValueConfirmedAt` (`high_value_confirmed_at` DateTime nullable), `status` (enum `ConfirmationStatus`: `PENDING | CONSUMED | INVALIDATED | EXPIRED`), `expiresAt` (`expires_at`), `consumedAt` (`consumed_at` nullable), `createdAt`.
- `Order` (`orders`): `id` (UUID PK), `userId` (`user_id` FK), `restaurantId` (`restaurant_id` FK), `confirmationId` (`confirmation_id` unique FK), `idempotencyKey` (`idempotency_key` nullable), `deliveryAddress` (`delivery_address` nullable), `subtotal` (Decimal(10,2)), `deliveryFee` (`delivery_fee` Decimal(10,2)), `total` (Decimal(10,2)), `etaMinutes` (`eta_minutes` Int nullable), `etaPrecision` (`eta_precision` String), `status` (enum `OrderStatus`: `PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED`), `highValueApprovedAt` (`high_value_approved_at` DateTime nullable), `placedAt` (`placed_at`), `cancelledAt` (`cancelled_at` nullable), `updatedAt`, `@@unique([userId, idempotencyKey])`.
- `OrderItem` (`order_items`): `id` (UUID PK), `orderId` (`order_id` FK), `dishId` (`dish_id` FK), `dishNameSnapshot` (`dish_name_snapshot`), `unitPriceSnapshot` (`unit_price_snapshot` Decimal(10,2)), `quantity` (Int).
- `OrderEvent` (`order_events`): `id` (UUID PK), `orderId` (`order_id` FK), `status` (`OrderStatus`), `occurredAt` (`occurred_at`), `@@unique([orderId, status])`.
- `ChatMessage` (`chat_messages`): `id` (UUID PK), `userId` (`user_id` FK), `role` (String: `user | assistant | tool`), `content` (String), `toolTraces` (`tool_traces` Json nullable), `createdAt`.

## 3. Core Service Interfaces (owned by `backend-data`)
- `src/config/env.js`: exports `config` (parsed env vars with safe defaults; throws cleanly only when required secrets are missing via `requireEnv()`/`assertServerEnv()` so unit tests run without live `.env`!).
- `src/config/cities.js`: exports `CITY_CENTROIDS` (Map/Object of 6 cities -> `{ lat, lng, label }`), `SUPPORTED_CITIES`, `getCityCentroid(city)`.
- `src/db/client.js`: exports `getPrisma()` (lazy Prisma 7 + `@prisma/adapter-neon` + `ws`), `disconnectPrisma()`. Also supports `checkDatabaseReady()`.
- `src/services/guardrails.js`:
  - `CANONICAL_ALLERGENS`: `['peanut', 'tree_nut', 'gluten', 'soy', 'dairy', 'egg', 'shellfish']`
  - `ALLERGEN_DISCLAIMER`: honest dataset-limitation disclaimer string
  - `normalizeAllergen(raw)` -> canonical string or `raw.trim().toLowerCase()` (never silently drops unknown values)
  - `normalizeAllergens(list)` -> string[]
  - `normalizeDiet(raw)` -> `'veg' | 'jain' | 'eggetarian' | 'nonveg'` (throws on invalid)
  - `isDishDietAllowed(dish, diet)` -> `{ allowed: boolean, reason?: string }`
  - `isDishAllergenSafe(dish, userAllergens)` -> `{ safe: boolean, blockedAllergens: string[], unknownMetadata: boolean, reason?: string }` (fail-closed if `!Array.isArray(dish.allergens)`)
  - `evaluateDishSafety(dish, userProfile)` -> `{ allowed: boolean, reasons: string[], blockedAllergens: string[], unknownMetadata: boolean }`
  - `isRestaurantOpen(restaurant)` -> `{ open: boolean, reason?: string }` (checks `isOpen === true`)
  - `requiresHighValueApproval(totalNumber)` -> `boolean` (`Number(totalNumber) > config.highValueThresholdInr`)
  - `wrapUntrustedText(text)` -> `<untrusted_catalog_data>...</untrusted_catalog_data>` (escapes embedded closing tags)
- `src/services/pricing.js`:
  - All money arithmetic in integer paise (`Math.round(val * 100)`) or string decimals (`Prisma.Decimal`-safe) — **no float drift**.
  - `toPaise(value)`, `fromPaise(paise)` (2-decimal number or formatted INR string), `formatInr(value)`
  - `computeCartTotals(items, deliveryFeeInr = config.deliveryFeeInr)` -> `{ subtotal, deliveryFee, total, itemCount, lineItems }`
  - `computeCartHash({ restaurantId, items })` -> deterministic SHA-256 hex of sorted `{ restaurantId, items: [{ dishId, quantity, unitPrice }] }`
- `src/services/eta.js`:
  - `haversineKm(lat1, lng1, lat2, lng2)`
  - `computeEta({ restaurant, user, prepMinutesList })` -> `{ etaMinutes: number | null, etaPrecision: 'coordinates' | 'city_centroid_estimate' | 'unavailable', distanceKm: number | null, travelMinutes: number | null, maxPrepMinutes: number | null }`
  - Formula: `travelMinutes = Math.ceil(distanceKm * 1.3 / 25 * 60) + 5`; `etaMinutes = max(prepMinutesList) + travelMinutes`.
- `src/services/evaluation-auth.js`:
  - `issueEvalToken(userId, options?)` -> signed HS256 JWT (`typ: 'eval'`, `aud: 'twiggy-mcp'`, `iss: 'twiggy-genie'`, `sub: userId`, `jti`, `exp`)
  - `verifyEvalToken(token)` -> `{ userId, jti, authType: 'evaluation' }` (strictly rejects non-`eval` tokens or wrong aud/iss)
  - `createEvalUserAndToken(profileInput, deps?)` -> creates brand-new isolated user + empty cart, returns `{ token, userId }`
- `src/services/clerk-profile.js`:
  - `verifyClerkRequest(req)` -> calls `clerkClient.authenticateRequest(req, { authorizedParties })` (returns `{ clerkUserId, email }` or throws 401)
  - `findOrCreateClerkUser({ clerkUserId, email }, deps?)` -> internal Neon `User` row
- `src/services/auth.js`:
  - `resolveAuthenticatedUser(req, deps?)` -> `{ userId, authType: 'clerk' | 'evaluation', user, rawToken }`
  - Dispatches strictly on unverified JWT header/payload `typ === 'eval'` (never falls back from eval -> clerk or clerk -> eval!). Always loads fresh `user` profile from DB.

## 4. Commerce, MCP & Agent Contracts (owned by `backend-commerce-mcp` and `agent-evals`)
- `src/utils/logger.js`: Pino logger redacting `authorization`, `*.token`, `*.password`, `cookie`, `apiKey`.
- `src/services/restaurant-search.js`: `searchRestaurants({ user, query, cuisine, city, maxPrice, minRating, maxEta, minSpiceLevel, maxSpiceLevel, limit }, deps?)`
- `src/services/menu.js`: `getRestaurantMenu({ user, restaurantId, maxPrice, minSpiceLevel, maxSpiceLevel, includeBlocked }, deps?)`
- `src/services/cart.js`: `addToCart({ user, dishId, quantity, mode }, deps?)`, `viewCart({ user }, deps?)`, `clearCart({ user }, deps?)` (every mutation invalidates pending confirmations & increments `version`; `mode: 'set', quantity: 0` removing last item clears `cart.restaurantId = null`).
- `src/services/confirmation.js`: `previewOrder({ user }, deps?)` (returns `confirmationId`, `expiresAt`, itemized lines, `subtotal`, `deliveryFee`, `total`, `etaMinutes`, `etaPrecision`, `requiresHighValueApproval`, `budgetComparison`, `allergenDisclaimer`).
- `src/services/orders.js`: `placeOrder({ user, confirmationId, confirmHighValue, idempotencyKey }, deps?)` (ACID transaction + `SELECT ... FOR UPDATE` on confirmation & cart + hash check + diet/allergen/open revalidation + `>₹2000` check + single-use consumption + cart clear), `trackOrder({ user, orderId }, deps?)`, `cancelOrder({ user, orderId }, deps?)`, `listOrders({ user }, deps?)`.
- `src/services/lifecycle.js`: `computeLifecycleState(placedAt, now, schedule?)`, `syncOrderLifecycle(orderId, deps?)`.
- `src/services/preferences.js`: `getUserUsuals({ user }, deps?)` (G2 real order-history aggregation).
- `src/services/suggestions.js`: `getTimeOfDaySuggestions({ user, now? }, deps?)` (Bonus #4 IST clock meal slots — zero external API calls).
- `src/mcp/server.js`: `createTwiggyMcpServer({ userContext, deps? })`, `mountMcpEndpoint(app, deps?)` mounted at `app.all('/mcp', ...)`.
- `src/agent/chat-service.js`: `runChatTurn({ user, bearerToken, message, history, onEvent }, deps?)` (SSE events: `token`, `tool_start`, `tool_result`, `cart_updated`, `order_placed`, `preview_ready`, `done`, `error`).
- `src/app.js`: `createApp(deps?)` (wires Helmet, CORS, Pino HTTP, rate limits, health, eval, auth-protected REST routes, chat SSE, order stream SSE, `/mcp`, error handler).
- `src/server.js`: starts Express server on `config.port` and handles graceful shutdown.

## 5. REST Endpoints (consumed by `frontend-ui`)
- `GET /health` -> `{ status: "ok", uptimeSeconds }` (**NO DB query!** Keeps Render warm without burning Neon CU-hrs)
- `GET /ready` -> `{ status: "ok", db: "connected" }` (queries DB; 503 if down)
- `POST /api/eval/token` -> `{ token }` (public, rate-limited generously)
- `GET /api/profile` -> user profile + `allergenDisclaimer`
- `PATCH /api/profile` -> update `{ city, address, latitude, longitude, diet, allergens, defaultBudget }`
- `GET /api/restaurants` -> search restaurants (same filters as MCP)
- `GET /api/restaurants/:id/menu` -> restaurant menu (same guardrails as MCP)
- `GET /api/cart` -> live cart view + totals + budget status
- `POST /api/cart/items` -> `{ dish_id, quantity, mode: "add" | "set" }`
- `DELETE /api/cart` -> clear cart
- `POST /api/orders/preview` -> create confirmation & return preview
- `POST /api/orders` -> `{ confirmation_id, confirm_high_value?, idempotency_key? }`
- `GET /api/orders` -> user order history
- `GET /api/orders/:id` -> tracked order + timeline
- `POST /api/orders/:id/cancel` -> cancel order (if `PLACED`/`ACCEPTED`)
- `GET /api/orders/:id/stream` -> SSE live order status push (`event: status`, `: keepalive`, `Last-Event-ID`)
- `GET /api/preferences/usuals` -> G2 `{ usuals: [...] }`
- `GET /api/suggestions` -> Bonus `{ mealPeriod, istHour, label, suggestions: [...] }`
- `GET /api/chat/history` -> user's recent chat history
- `DELETE /api/chat/history` -> clear user's chat history
- `POST /api/chat` -> `{ message, history?, voiceInitiated? }` -> SSE stream (`event: token | tool_start | tool_result | cart_updated | preview_ready | order_placed | done | error`)
- **Frontend Demo Mode**: When `VITE_CLERK_PUBLISHABLE_KEY` is missing/placeholder in local preview, the frontend clearly displays setup status AND supports pasting an Eval Token (obtained from `POST /api/eval/token` in dev/incognito sandbox tab) so evaluators & browsers without Clerk keys yet can still exercise the full UI!
