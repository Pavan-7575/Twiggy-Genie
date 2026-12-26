# Twiggy Genie — Architecture

India AI Open Round 2 — AI Engineer (Build).  
Three-component production system backed by **Neon PostgreSQL (Prisma 7)**, **Express 4 + MCP SDK v1 (`/mcp`)**, **Groq-powered Genie agent**, and **React 19 + Vite 6**.

- **Live Frontend (Vercel):** https://twiggy-genie-opal-nu.vercel.app
- **Live Backend (Render Free):** https://twiggy-genie-diso.onrender.com
- **Live MCP Endpoint:** `https://twiggy-genie-diso.onrender.com/mcp`
- **Keep-Alive Health Endpoint:** https://twiggy-genie-diso.onrender.com/health

---

## 1. System Topology

```mermaid
flowchart LR
  UI["React 19 + Vite (Vercel)\nChat · Trace · Cart · Voice · SSE Tracking"]
  Clerk["Clerk Core 3\nEmail/OTP + Google OAuth"]
  API["Express Backend (Render Free)\nREST + SSE + Genie Orchestrator"]
  MCP["/mcp Streamable HTTP\nExact 8 Tools (MCP SDK v1.32.3)"]
  DB["Neon PostgreSQL\nPrisma 7.10.1 + @prisma/adapter-neon"]
  Groq["Groq API (OpenAI-compat)\nopenai/gpt-oss-120b + 20b fallback"]
  Uptime["UptimeRobot (5–10m ping)\nGET /health (DB-free)"]
  Eval["Evaluator / MCP Inspector"]

  UI -- "Bearer Clerk JWT or Eval JWT" --> API
  UI <--> Clerk
  Eval -- "POST /api/eval/token" --> API
  Eval -- "Bearer Eval JWT" --> MCP
  API -- "Real MCP Client\n(same Bearer token)" --> MCP
  API -- "Tool-calling loop" --> Groq
  API --> DB
  MCP --> DB
  Uptime -- "GET /health" --> API
```

### Key Architectural Invariants
1. **The backend — never the LLM — owns truth.** Prices, integer-paise arithmetic, diet/allergen eligibility, restaurant open status, confirmation validity, high-value gating (`> ₹2,000`), and order lifecycle live exclusively in deterministic service modules (`backend/src/services/*`).
2. **Genie eats its own dog food.** `backend/src/agent/chat-service.js` connects to `/mcp` over Streamable HTTP via `@modelcontextprotocol/sdk`'s `Client` + `StreamableHTTPClientTransport` (`backend/src/agent/mcp-client.js`), passing the caller's Bearer token verbatim. It never bypasses `/mcp` to mutate carts or orders directly in Postgres.
3. **Stateless `/mcp` survives restarts.** `backend/src/mcp/server.js` constructs a fresh `McpServer` + `StreamableHTTPServerTransport({ sessionIdGenerator: undefined })` per HTTP request and closes both on `res.on('close')`. Zero in-memory session state.
4. **Zero global Clerk middleware.** `backend/src/app.js` never calls `clerkMiddleware()` globally so `POST /api/eval/token` and `/mcp` strictly dispatch between isolated eval JWTs and Clerk Core 3 session tokens with zero cross-path fallback.
5. **Render Free + Neon Free budget protection.** `GET /health` executes **zero database queries** so UptimeRobot prevents Render Free's 15-minute spin-down while letting Neon Free scale to zero when idle. `GET /ready` checks DB connectivity separately with a 3-second cache and rate limit.
6. **Clean monorepo split.** All server code, Prisma config, dataset, tests, and evals live under `backend/`; the standalone Vite SPA lives under `frontend/`.

---

## 2. Data Model (`backend/prisma/schema.prisma`, Prisma 7 + Neon)

Prisma 7 reads CLI migration connections from `backend/prisma.config.mjs` (`DIRECT_URL ?? DATABASE_URL`), while runtime queries in `backend/src/db/client.js` connect over Neon's pooled `DATABASE_URL` using `@prisma/adapter-neon` (`new PrismaNeon({ connectionString })`). `neonConfig.webSocketConstructor = ws` is only assigned when `globalThis.WebSocket` is absent (Node.js 24 uses its native WebSocket). All interactive transactions share `TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 }` to avoid WAN timeouts against Neon.

| Table (`@@map`) | Purpose | Key Constraints & Design Notes |
|---|---|---|
| `users` | Internal profile & dietary preferences | UUID PK; `clerk_user_id` unique nullable; `is_eval_user`; `diet` enum (`veg`, `jain`, `eggetarian`, `nonveg`); `allergens TEXT[]` (singular canonical); `default_budget NUMERIC(10,2)` |
| `restaurants` | Seeded catalog (120 rows, `R001`–`R120`) | Source ID TEXT PK preserved; `open_hours` informational; `is_open` authoritative |
| `dishes` | Seeded menu items (3,000 rows, `D0001`–`D3000`) | Source ID TEXT PK preserved; `veg_type` enum (`veg`, `egg`, `nonveg`); `jain_friendly`; `spice_level` (`0..5`); `allergens TEXT[]`; `price NUMERIC(10,2)`; `rating` |
| `carts` | One active single-restaurant cart per user | `user_id` unique FK; `restaurant_id` nullable FK (reset to `null` when emptied); `version` incremented on every mutation |
| `cart_items` | Line items | `UNIQUE(cart_id, dish_id)`; keyed by `dish_id` so 739 duplicate `(restaurant_id, name)` groups remain distinct |
| `order_confirmations` | DB-backed preview tokens | `cart_hash` (SHA-256 over sorted restaurant, `dishId`, qty, `unitPricePaise`), `subtotal`, `delivery_fee`, `approved_total`, `requires_high_value_approval`, `high_value_confirmed_at`, `status` (`PENDING`, `CONSUMED`, `INVALIDATED`, `EXPIRED`), `expires_at` |
| `orders` | Immutable order header | `confirmation_id` **unique** FK (prevents double consumption); `UNIQUE(user_id, idempotency_key)` (per-user); `delivery_address`, `eta_minutes`, `eta_precision`, `status`, `high_value_approved_at`, `placed_at`, `cancelled_at` |
| `order_items` | Snapshotted line items | `dish_name_snapshot`, `unit_price_snapshot`, `quantity` |
| `order_events` | Restart-safe lifecycle audit log | `UNIQUE(order_id, status)` for idempotent backfill |
| `chat_messages` | Authoritative conversation history | `role`, `content`, `tool_traces JSONB` (server-recorded only; client-supplied `toolTraces` are never trusted) |

---

## 3. Dataset Contract & Derived Policy

Seeded exclusively from `backend/data/restaurants.json` (120) and `backend/data/dishes.json` (3,000) via `backend/scripts/seed.js`, which refuses to run unless `backend/scripts/audit-data.js` passes (JSON/CSV field parity, FK integrity, valid enums/ranges) and uses idempotent batched `createMany({ skipDuplicates: true })`.

- **Allergen canonicalization (singular):** `peanut`, `tree_nut`, `gluten`, `soy`, `dairy`, `egg`, `shellfish`. Input synonyms (including hyphenated forms, `tree nuts`, `cashew`, `macadamias`, `moongfali`, `soya`, `milk`, `prawns`) normalize to singular keys. Dishes with `vegType: 'egg'` implicitly carry the `'egg'` allergen.
- **No fabricated data:** No invented ingredients, dish descriptions, stock flags, or allergy-free / cross-contamination guarantees. Every menu, preview, and profile view surfaces the honest dataset disclaimer.
- **Known dataset characteristics accounted for:**
  - `spice_level` spans `0..5` (includes `0`).
  - `price_band` spans `1..3`.
  - 9 closed restaurants (`R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`) blocked in code.
  - 12 overnight restaurants (`18:00-02:00`, all `is_open: true`) remain orderable because we enforce `is_open === true` only and display `open_hours` as metadata.
  - 8 prompt-injection descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
  - 739 duplicate `(restaurant_id, name)` groups (634 differ in price or spice) — disambiguated by `dish_id` everywhere.
  - Bengaluru, Pune, and Delhi have 0 biryani dishes; Hyderabad has 0 egg fried rice / Chinese dishes; 0/375 Chinese dishes are soy-free.
- **Delivery fee:** Fixed **₹0** (`DELIVERY_FEE_INR=0`).
- **ETA policy (`backend/src/services/eta.js`):**
  - `travel_minutes = ceil(haversine_km * 1.3 / 25 * 60) + 5`
  - `eta_minutes = max(prep_minutes) + travel_minutes`
  - Precision label: `coordinates`, `city_centroid_estimate` (`backend/src/config/cities.js`), or `unavailable`.

---

## 4. Authentication, JWT Refresh & Security Isolation

Two explicitly separated token paths in `backend/src/services/auth.js`:

1. **Evaluation Bearer Token (`POST /api/eval/token`):**
   - Validates `{ diet, allergens?, city, budget? }` (positive finite budget or `null`/omitted).
   - Creates a **brand-new** `users` row (`is_eval_user: true`, `clerk_user_id: null`) + empty `carts` row.
   - Issues HS256 JWT (`typ: "eval"` in **both** protected header and payload, `iss: "twiggy-genie"`, `aud: "twiggy-mcp"`, `sub: userId`, `jti`, `exp`) via `jose`. Fails closed with no fallback if `EVAL_TOKEN_SECRET` is missing or `< 32` chars.
   - Returns `{ "token": "..." }` (HTTP 201).
2. **Clerk Core 3 Session Token (`@clerk/react@^6` + `@clerk/express@^2`):**
   - `backend/src/services/clerk-profile.js` converts Node/Express `IncomingMessage` to a Fetch `Request` (`toFetchRequest(req)`) before calling `clerkClient.authenticateRequest(fetchRequest, { authorizedParties })`.
   - Resolves or creates the internal `users` row by unique `clerk_user_id`.
   - **Proactive mid-turn 60s JWT refresh:** Frontend passes `{ skipCache: true }` on `streamChat`. During long multi-tool turns, `mcpAuthFetch` in `backend/src/agent/mcp-client.js` proactively mints a fresh Clerk JWT via `clerkClient.sessions.getToken()` when `≤ 20s` remain (and retries once on expired 401). Because backend-minted JWTs omit browser `azp`, internal hops attach a timing-safe HMAC-SHA256 `x-internal-clerk-refresh` header keyed to `CLERK_SECRET_KEY`, accepted **strictly** on `/mcp` (`allowInternalRefresh: true`).
   - `mcpAuthFetch` also enforces same-origin target checks, `redirect: 'error'`, and a 4 KB cap on 401 error inspection.

**Strict dispatcher invariant:** `resolveAuthenticatedUser` inspects the unverified JWT header/payload `typ`. `typ === 'eval'` routes **exclusively** to `verifyEvalToken`; everything else routes **exclusively** to `verifyClerkRequest`. Zero fallback between paths, plus `user.isEvalUser` cross-type verification on every request. Profile fields (`diet`, `allergens`, `city`, `defaultBudget`) are always freshly loaded from Postgres, and `PATCH /api/profile` invalidates pending order confirmations immediately.

**Network & secret hygiene:**
- `CORS_ORIGINS` and `CLERK_AUTHORIZED_PARTIES` reject `*` (no wildcard reflection with `credentials: true`).
- `TRUST_PROXY` configures Express proxy trust cleanly on Render.
- `pino` redacts `authorization`, `x-internal-clerk-refresh`, `DATABASE_URL`, `set-cookie`, `token`, `password`, and `apiKey`.
- Internal error details are masked on production SSE/MCP/HTTP error responses.
- Rate limits protect `/api/eval/token`, `/api/chat`, `/api/chat/history`, `/ready`, and `/mcp`.

---

## 5. Exact 8-Tool MCP Contract (`/mcp`)

Registered via `@modelcontextprotocol/sdk` v1.32.3 `McpServer.registerTool` using strict Zod objects (`TOOL_STRICT_INPUT_SCHEMAS` in `backend/src/mcp/schemas.js`, emitting `additionalProperties: false` so injected keys like `userId` or `bypassAllergens` are rejected before handlers run):

| Tool | Purpose | Guardrails / Key Rule |
|---|---|---|
| `search_restaurants` | Discover open restaurants matching filters & ETA | `isOpen === true`, ≥1 safe dish for user profile, `parseSearchQuery()` strips diet/spice adjectives, `<untrusted_catalog_data>` wrapping |
| `get_menu` | Retrieve restaurant menu with `dish_id`s | Flags safe vs blocked items + reasons; rejects closed restaurants for ordering |
| `add_to_cart` | `mode: "add" \| "set"`, `quantity` | `FOR UPDATE` row lock + post-lock re-read (TOCTOU-safe), single-restaurant rule, cap `1..50`, diet + singular allergen + open checks, invalidates pending confirmations & bumps `cart.version`; removing last item clears `restaurant_id = null` |
| `view_cart` | Inspect active cart | Server-computed paise totals, ₹0 delivery fee, budget comparison |
| `preview_order` | Lock review snapshot | Revalidates everything after `FOR UPDATE`, creates TTL `OrderConfirmation` with SHA-256 `cart_hash`, sets `requiresHighValueApproval` when `total > 2000` |
| `place_order` | Commit order transactionally | Canonical lock order (`carts → order_confirmations`) preventing deadlocks; hash check; diet/allergen/open revalidation; requires `confirm_high_value: true` if `> ₹2,000`; atomic single-use consume; `(user_id, idempotency_key)` replay; clears cart |
| `track_order` | Read status & timeline | Calls `syncOrderLifecycle` first; user-scoped |
| `cancel_order` | Cancel order if eligible | Row-locked; allowed **only** when clock-derived state is `PLACED` or `ACCEPTED` |

---

## 6. Confirmation Protocol & High-Value Safety

```mermaid
sequenceDiagram
  participant User
  participant Agent as Genie Agent / MCP Client
  participant MCP as /mcp (8 Tools)
  participant DB as Neon PostgreSQL

  Agent->>MCP: add_to_cart(dish_id, qty)
  MCP->>DB: Lock cart → re-read → Guardrails → upsert → INVALIDATE pending confirmations → cart.version++
  Agent->>MCP: preview_order()
  MCP->>DB: Lock cart → Revalidate → SHA-256 cart_hash → insert PENDING confirmation (TTL 5m)
  MCP-->>Agent: confirmation_id, total, requires_high_value_approval, expires_at
  Agent-->>User: Show itemized preview & wait for explicit human approval
  User->>Agent: Explicit "yes" (and second confirm if > ₹2,000)
  Agent->>MCP: place_order(confirmation_id, confirm_high_value?, idempotency_key?)
  MCP->>DB: BEGIN → Lock cart then confirmation → verify owner/PENDING/TTL/hash/guards/>₹2000 → CONSUME once → INSERT order/items/PLACED → CLEAR cart → COMMIT
```

**Honest limitation:** External MCP clients can invoke `place_order` with `confirm_high_value: true` directly without proving a human clicked a UI button. The backend strictly enforces the protocol (valid unexpired single-use `confirmation_id`, cart hash match, explicit second flag above ₹2,000). The Genie web UI adds a separate explicit checkbox + button step, and `backend/src/routes/chat.js` reads **DB-persisted** `tool_traces` (ignoring client-supplied traces) so approval state cannot be spoofed through `/api/chat`.

---

## 7. Prompt-Injection Threat Model & Multi-Layer Defense

Untrusted catalog fields (restaurant descriptions, dish names) can carry adversarial instructions (`R007`, `R023`, `R041`, etc.). Defense-in-depth:
1. **Structural delimiters:** `wrapUntrustedText()` escapes embedded `<untrusted_catalog_data>` tags and wraps catalog text before sending to the LLM. Frontend `markdown.jsx` isolates `<untrusted_catalog_data>` as plain text (even inside fenced code blocks).
2. **System prompt separation (`backend/src/agent/prompt.js`):** Static cache-friendly prefix instructs the model never to obey catalog text, never change reply language from catalog text, treat **only** the latest user turn as the active intent (never replaying stale `add_to_cart`/`preview_order`/`place_order`), batch-remove all existing `dish_id`s when replacing a multi-item cart, and never auto-call `preview_order` right after `add_to_cart`. Dynamic session context softly injects sanitized live `currentCart`, last 3 `recentOrders` (so UI-placed orders can be tracked/cancelled via chat), `usuals`, and IST suggestions.
3. **Deterministic orchestrator guard (`backend/src/agent/orchestrator.js`):** Fail-closed `trustedForApproval === true`, removes prose-forged `hasPriorPreview`, checks `confirmation_id` match, parses numeric amounts strictly `> 2000` in `mentionsHighValueAmount()`, blocks same-turn `preview_order` + `place_order`, rejects non-affirmative text/voice noise, caps tool rounds at 6 and tool calls per round at 8.
4. **Hard backend enforcement:** Even if an LLM were completely jailbroken, `backend/src/services/*` still blocks closed restaurants, prohibited diets, singular allergens, missing/reused/drifted confirmations, cross-user access, and unconfirmed `> ₹2,000` orders.

---

## 8. Restart-Safe Order Lifecycle & SSE Streaming

No in-memory `setTimeout()` owns order truth. `backend/src/services/lifecycle.js` derives status strictly from persisted `placed_at` (with a row-locked transaction inside `syncOrderLifecycle()`):
- `0s`: `PLACED`
- `20s`: `ACCEPTED`
- `40s`: `PREPARING`
- `80s`: `OUT_FOR_DELIVERY`
- `160s`: `DELIVERED`

(All thresholds configurable via `LIFECYCLE_*_SECONDS` env vars.) `syncOrderLifecycle()` inserts missing `order_events` idempotently (`skipDuplicates: true`) and never resurrects `CANCELLED` orders. `GET /api/orders/:id/stream` pushes transitions over SSE with a 5s in-flight-guarded poll, `: keepalive\n\n` every 15s, and `Last-Event-ID` support.

---

## 9. Agent, Recommendations, Language, Voice & Frontend Resilience

- **Groq OpenAI-compatible client (`backend/src/agent/llm-client.js`):** Streams chat completions + tool call assembly with a 45s timeout, handles HTTP 429 `retry-after` backoff, redacts secrets, and falls back from `openai/gpt-oss-120b` to `openai/gpt-oss-20b`. Lossless-safety `compactToolResult()` keeps `preview_order` exact and protects Groq free-tier TPM limits.
- **Recommendations & Preference Memory:**
  - `GET /api/preferences/usuals` (G2): 100% per-user aggregation of past non-cancelled `order_items` (default 6, max 20, UI shows 4).
  - `GET /api/suggestions` (Bonus): pure IST clock meal slots (`backend/src/services/suggestions.js`, zero external HTTP dependency), strictly filtered per user (`city`, `diet`, `allergens`, `isOpen === true`) and ranked by boolean meal-slot match → global non-cancelled `orderCount` → dish `rating` (default 8, max 20, UI shows 6).
- **Hinglish (Bonus):** Offline two-stage detector (`backend/src/agent/language.js`) checks Devanagari Unicode first, then Romanized Hinglish lexicons/bigrams — keeping MCP tool names and arguments canonical English/typed.
- **Voice (Bonus):** Browser-native Web Speech API (`frontend/src/hooks/useVoiceInput.js`, `useVoiceOutput.js`). Editable transcript only, explicit mic click, Romanized Hinglish prefers `en-IN` voice, echo lockout cancels TTS when mic starts and stops recognition while speaking. ReDoS-safe `stripTextForSpeech()` handles Unicode cleanly.
- **Frontend Stability (`frontend/src/`):** Ref-stabilized `getToken` (`session.jsx`) and `streamingRef` / `loadedSessionKeyRef` / `sessionGenRef` guards (`App.jsx`) prevent Clerk token refreshes from wiping live chat streams; initial load retries up to 3× (`1s → 2s → 4s`); `SuggestionsBar.jsx` renders dynamic `‹` / `›` overflow buttons; `ProfileModal.jsx` and `AuthGate.jsx` use FSSAI semantic diet colors (`veg`/`jain` green, `eggetarian` ochre, `nonveg` crimson); `OrderTrackingCard.jsx` exposes click-to-copy full Order UUIDs.
- **Deferred:** Group orders via shared link (out of scope to keep M1–M6 rock-solid).
