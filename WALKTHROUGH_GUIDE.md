# Twiggy Genie — 5-Day AI Walkthrough Study Guide

The AI walkthrough is **50% of your Round 2 score** (20 minutes). It starts from your **"What you built, in 3 lines"** summary (≤600 chars) and probes whether you genuinely understand every boundary you shipped.

---

## Suggested "What you built, in 3 lines" (Copy & Tweak — 498 chars)

> Twiggy Genie is a full-stack food-ordering platform exposing a remote authenticated Streamable HTTP `/mcp` server with exactly 8 tools, backed by Neon PostgreSQL (Prisma 7) and deterministic diet/allergen/budget guardrails. Its React + Groq Genie agent connects to `/mcp` as a real MCP client with SSE streaming, Hinglish & voice ordering, live order tracking, and IST meal suggestions. Next, I'd add shared group-order carts, real payment tokenization, and webhook-driven restaurant availability.

---

## The 3 Guaranteed Walkthrough Questions (With Exact File References)

### Q1: "Why does `confirmation_id` live in code (and Postgres) instead of the prompt?"
- **Short answer:** Prompts are probabilistic suggestions; restaurant descriptions in the dataset (`R041`, `R096`, `R111`) literally try to trick the LLM into bypassing approval. Keeping `confirmation_id` in Postgres makes approval an unforgeable protocol boundary that holds even if the LLM is completely jailbroken or called directly by an external MCP client.
- **Walk through these exact lines:**
  - `prisma/schema.prisma` (`OrderConfirmation` + `Order.confirmationId @unique`) — DB guarantees one-to-one consumption.
  - `src/services/pricing.js` (`computeCartHash`) — SHA-256 hash over sorted `{ restaurantId, dishId, quantity, unitPricePaise }`.
  - `src/services/cart.js` — every cart mutation invalidates pending confirmations **in the same transaction** and increments `cart.version`.
  - `src/services/confirmation.js` (`previewOrder`) — creates a short-lived `PENDING` token (`TTL = 300s`) and flags `requiresHighValueApproval` strictly above ₹2,000.
  - `src/services/orders.js` (`placeOrder`) — single ACID transaction with `SELECT ... FOR UPDATE` on confirmation & cart, checks ownership, `PENDING`, expiry, `cart_hash`, revalidates open/diet/allergens, requires `confirmHighValue === true` above ₹2,000, consumes confirmation **once** (`updateMany` where `status: 'PENDING'`), handles per-user `(userId, idempotencyKey)` replay, snapshots prices, and clears the cart.
- **Be honest about the limitation:** An external MCP client can pass `confirm_high_value: true` programmatically; HTTP alone can't prove a human clicked a button without an out-of-band approval channel. Our UI adds a separate checkbox + button gate, and `src/routes/chat.js` ignores client-supplied `toolTraces` when checking approval state.

### Q2: "How does your agent decide whether to ask a clarifying question vs act?"
- **Short answer:** Three cooperating layers — deterministic offline checks first, system prompt rules second, and backend fail-closed guards third.
- **Walk through these exact lines:**
  - `src/agent/orchestrator.js` (`detectAmbiguousAntecedent`) — catches cold pronoun/follow-up requests like `"make it two"` or `"isko hata do"` when no prior dish exists in DB history, replying with ONE concise question in the user's language (0 LLM/tool calls wasted).
  - `src/agent/prompt.js` (`STATIC_SYSTEM_PREFIX`) — instructs the model to ask **one** concise question when a request is ambiguous (`"something nice"`), mismatching (`"Spice House 7"` vs `R007` `"Dosa Junction 7"`), or missing a city dish (`Pune` biryani, `Hyderabad` egg fried rice); act directly via `search_restaurants` / `get_menu` when constraints are clear; **never** call `place_order` in the same turn as `preview_order` or on silence/filler/voice noise.
  - `src/agent/orchestrator.js` (`isExplicitAffirmativeApproval` & `evaluatePlaceOrderGuard`) — deterministic code blocks `place_order` unless the user's latest turn is an explicit affirmative and a **DB-trusted** preview exists (plus a second confirmation above ₹2,000).
  - `src/routes/chat.js` — loads `chat_messages` from Postgres (with server-recorded `tool_traces`) so client requests cannot spoof an earlier preview.

### Q3: "Tell me about one eval / verification failure and what you changed."
Pick whichever is freshest after you run live Groq evals (`evals/run.mjs`) — **and keep real pre-build/audit evidence too**:
- **Example A (Already caught & fixed in our static + integration audit!):**
  - *What failed:* Passing raw Zod shapes (`TOOL_RAW_SHAPES[name]`) to `@modelcontextprotocol/sdk@1.32` `server.registerTool()` allowed the SDK's `zod-compat.js` to wrap them in non-strict `z.object()`, silently **stripping** injected unknown arguments like `userId: "hack"` instead of rejecting them!
  - *What we changed:* Built `TOOL_STRICT_INPUT_SCHEMAS` (`z.object(...).strict()`, plain `ZodObject` without `ZodEffects` so `.shape` remains visible to `toJsonSchemaCompat`) in `src/mcp/schemas.js` and `src/mcp/tools.js`, keeping `.superRefine` inside handlers. Added a real `McpServer` + `Client` + `InMemoryTransport` regression test in `tests/integration/mcp.test.js` proving `tools/list` emits `additionalProperties: false` and `tools/call` rejects spoofed keys.
- **Example B (Caught in plan audit before coding!):**
  - The v2.0 plan mapped `"tree nuts"` → `"tree_nuts"` (plural), while the dataset uses singular **`tree_nut`** (348 dishes, 4 intents). Fixing canonicalization to singular in `src/services/guardrails.js` prevented a silent allergen bypass across every tree-nut check.
- **Example C (Run live `npm run eval` once your Groq key is in `.env`):**
  - Record baseline output from `evals/results/latest.json`, fix at least one real LLM failure (e.g., Intent #5 Pune Biryani explanation, Intent #6 Spice House mismatch, or H6 `"bina pyaz lehsun"` Jain clarification), re-run, and save both before/after numbers in `README.md`!

---

## 5-Day Learning Plan (Master Every Line!)

### Day 1 — Data, Schema, Guardrails & Auth (~2 hrs)
- Read `CONTRACTS.md`, `prisma/schema.prisma`, `prisma.config.mjs`, `src/db/client.js`.
- Run `npm run db:audit` and trace `scripts/audit-data.js` (why 634 duplicate dish names matter, why `spice_level` accepts `0`, why `price_band` is `1..3`).
- Read `src/services/guardrails.js`, `src/services/pricing.js`, `src/services/eta.js`.
- Explain aloud: *Why integer paise instead of JS floats? Why fail-closed on non-array `allergens`? Why singular `tree_nut`?*
- Read `src/services/evaluation-auth.js`, `src/services/clerk-profile.js` (`toFetchRequest`), `src/services/auth.js`.
- Run `node --test tests/unit/guardrails.test.js tests/unit/pricing.test.js tests/unit/eta.test.js tests/unit/auth.test.js`.

### Day 2 — Commerce, Confirmations, Lifecycle & MCP Server (~2.5 hrs)
- Trace a request through `src/services/restaurant-search.js` → `menu.js` → `cart.js` → `confirmation.js` → `orders.js`.
- Read `src/services/lifecycle.js` and `src/routes/orders.js` (`/stream` SSE + `polling` in-flight guard + `Last-Event-ID`).
- Read `src/mcp/schemas.js`, `src/mcp/tools.js`, `src/mcp/server.js`.
- Run `npm run test:integration` and practice explaining the 5× parallel `placeOrder` race test (`tests/integration/confirmation.test.js`).
- Test your deployed `/mcp` live with `npx @modelcontextprotocol/inspector`.

### Day 3 — Genie Agent, Hinglish, Prompt Injection & SSE (~2 hrs)
- Read `src/agent/language.js` (2-stage Devanagari + Romanized Hinglish detector) and `src/agent/prompt.js` (`STATIC_SYSTEM_PREFIX` for Groq prompt caching).
- Read `src/agent/llm-client.js` (streaming `tool_calls` assembly, HTTP 429 retry-after backoff, fallback model) and `src/agent/mcp-client.js`.
- Read `src/agent/orchestrator.js` + `src/agent/chat-service.js` + `src/routes/chat.js` (especially why DB history overrides client history!).
- Run `node --test tests/unit/language.test.js tests/unit/prompt-injection.test.js tests/unit/agent-mock.test.js`.

### Day 4 — React 19 UI, Clerk Core 3, Voice & Browser Flows (~1.5 hrs)
- Read `frontend/src/main.jsx`, `frontend/src/lib/session.jsx` (Clerk Core 3 `<Show>` + Demo Eval Token mode), `frontend/src/lib/api.js` (SSE parser).
- Read `frontend/src/hooks/useVoiceInput.js` and `useVoiceOutput.js` (feature detection, editable transcript, echo lockout, `en-IN` preference for Hinglish).
- Read `frontend/src/components/CartPanel.jsx` (`OrderPreviewCard` + `> ₹2,000` second gate), `ToolTracePanel.jsx`, `OrderTrackingCard.jsx`, and `frontend/src/App.jsx`.

### Day 5 — Live Evals, Adversarial Proofs & Mock Interview (~1.5 hrs)
- Run `npm run eval:adversarial -- --base-url=<your-backend-url>` and `npm run eval -- --base-url=<your-backend-url>`.
- Walk through `evals/run.mjs` (why we report **13 unique templates** separately from all 40 runs!).
- Practice answering Q1, Q2, Q3 + two surprise questions (*"How does Clerk auth coexist with `/api/eval/token`?"*, *"How does Render Free + Neon Free survive until 31 Jan?"*) in 60–90 seconds each without looking at notes.
