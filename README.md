# Twiggy Genie

India AI Open Round 2 — AI Engineer (Build): a food-ordering Commerce API, remote authenticated **Streamable HTTP MCP server** (`/mcp`, exact **8 tools**), and **Genie**, an AI ordering assistant that calls those exact MCP tools with strict server-side dietary, allergen, budget, confirmation, and prompt-injection guardrails.

- **Architecture & Threat Model:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Verification & Eval Report:** [EVAL_REPORT.md](./EVAL_REPORT.md)
- **Frozen Module Contracts:** [CONTRACTS.md](./CONTRACTS.md)

---

## Feature Status Matrix

| Requirement | Status | Notes |
|---|---|---|
| **M1** Auth & profile (Clerk Core 3 + per-user isolation) | Implemented & Verified (live Clerk dev `<SignIn />` rendered) | `@clerk/react@^6` (`<Show>`), `@clerk/express@^2` (`toFetchRequest`), isolated `POST /api/eval/token`, incognito Demo Eval Session launcher |
| **M2** Commerce API (search, filters, ETA, menu, cart, lifecycle) | Implemented & Verified (live Neon Postgres) | Fixed ₹0 delivery fee, `city_centroid_estimate`, `is_open` enforcement (`open_hours` informational), restart-safe `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| **M3** Remote MCP server (`/mcp`, exact 8 tools) | Implemented & Verified (live Neon + `/mcp`) | `@modelcontextprotocol/sdk@1.32.3` stateless Streamable HTTP, strict `.strict()` Zod schemas (`additionalProperties: false`), verified via `InMemoryTransport` & live HTTP |
| **M4** Genie agent (real MCP client, multi-turn, preview-first) | Implemented & Verified (live Groq `openai/gpt-oss-120b` + Neon) | Connects to `/mcp` via `StreamableHTTPClientTransport`, single clarifying Q on ambiguity, remove-old-then-add-new swaps, DB-authoritative `tool_traces` |
| **M5** Hard guardrails in code | Implemented & Verified (`15/15` live Neon adversarial pass) | Singular canonical `tree_nut` + 6 other allergens, `veg`/`jain`/`eggetarian`/`nonveg`, `> ₹2,000` second confirmation, `<untrusted_catalog_data>` delimiters, 5× parallel `place_order` single winner |
| **M6** End-to-end eval harness (`evals/run.mjs`) | Verified Live (`12/13` unique templates + `6/6` Hinglish) | Sequential runner for all 40 `data/intents.json` + 6 Hinglish cases with `retry-after` backoff and separate **13 unique template** breakdown |
| **G1** Streaming chat + readable tool trace | Implemented & Browser-Verified | SSE `token`, `tool_start`, `tool_result`, `cart_updated`, `preview_ready`, `order_placed`, `done`, `error` |
| **G2** Preference memory (`"Your usual"`) | Implemented & Verified | `GET /api/preferences/usuals` aggregates real past non-cancelled orders (no hardcoded restaurants) |
| **G3** Live order tracking pushed via SSE | Implemented & Browser-Verified | `GET /api/orders/:id/stream` (5s in-flight-guarded poll, 15s `: keepalive`, `Last-Event-ID`) |
| **Bonus:** Voice in/out | Implemented & Browser-Verified | Browser Web Speech API (`en-IN`/`hi-IN`), editable transcript, echo lockout, typed chat fallback |
| **Bonus:** Hinglish | Implemented & Unit-Verified | Offline 2-stage Devanagari + Romanized Hinglish detector (`src/agent/language.js`), canonical tool args |
| **Bonus:** Time-of-day suggestions | Implemented & Browser-Verified | Pure IST clock meal slots (`src/services/suggestions.js`, zero external Open-Meteo dependency) |
| **Bonus:** Group orders (shared link) | Out of scope | Intentionally deferred to protect M1–M6 correctness |

---

## Exact 8 MCP Tools (`/mcp`)

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order` *(returns single-use TTL `confirmation_id`)*
6. `place_order` *(requires valid unexpired `confirmation_id`; requires `confirm_high_value: true` above ₹2,000)*
7. `track_order`
8. `cancel_order` *(allowed only in `PLACED` or `ACCEPTED`)*

All tools obtain user identity **exclusively** from the verified `Authorization: Bearer <token>` context. Unknown input fields (such as injected `userId`) are strictly rejected (`additionalProperties: false`).

---

## Evaluation Token (`POST /api/eval/token`)

Creates a **brand-new isolated evaluation user** and empty cart on every call, returning the exact required shape `{ "token": "..." }` (HTTP 201):

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use that token directly as `Authorization: Bearer <token>` for `/mcp` (Streamable HTTP), REST routes, or MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --server-url https://YOUR-BACKEND.onrender.com/mcp
```

---

## Local Setup

**Prerequisites:** Node.js `>= 20.9.0` (tested on `v24.18.0`), Neon PostgreSQL project, Clerk application (Core 3), Groq API key.

```bash
# 1. Install backend & frontend dependencies
npm --prefix backend install
npm --prefix frontend install

# 2. Configure environment variables (placeholders only in backend/.env.example)
cp backend/.env.example backend/.env
# Also create frontend/.env with ONLY VITE_ variables:
#   VITE_API_BASE_URL=http://localhost:3000
#   VITE_CLERK_PUBLISHABLE_KEY=pk_test_...

# 3. Validate dataset & Prisma 7 schema, run migrations, seed 120 restaurants + 3,000 dishes
npm --prefix backend run db:audit
cd backend
npx prisma validate
npx prisma generate
npm run db:migrate
npm run db:seed
cd ..

# 4. Run backend (port 3000) and frontend (port 5173)
npm --prefix backend run dev
npm --prefix frontend run dev
```

*(Deployment note: set **Render Root Directory** to `backend` and **Vercel Root Directory** to `frontend`.)*

---

## Environment Variables (`.env.example`)

See [.env.example](./.env.example) for the full list:
- **Database (Neon + Prisma 7):** `DATABASE_URL` (pooled, runtime via `@prisma/adapter-neon`), `DIRECT_URL` (direct, CLI migrations via `prisma.config.mjs`).
- **Auth (Clerk Core 3):** `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLERK_AUTHORIZED_PARTIES`.
- **Eval Tokens:** `EVAL_TOKEN_SECRET` (long random secret, min 32 chars), `EVAL_TOKEN_TTL_SECONDS`.
- **LLM (Groq OpenAI-compatible):** `GROQ_API_KEY`, `GROQ_BASE_URL`, `GROQ_MODEL` (`openai/gpt-oss-120b`), `GROQ_FALLBACK_MODEL` (`openai/gpt-oss-20b`), `GROQ_INPUT_COST_PER_M`, `GROQ_OUTPUT_COST_PER_M`.
- **Frontend (`frontend/.env`):** `VITE_API_BASE_URL`, `VITE_CLERK_PUBLISHABLE_KEY` *(never place secrets in `VITE_*` variables).*

---

## Test Logins (Incognito Evaluation)

- **Instant Eval Profile (no login required):** Click **"Try Instant Demo"** on the login screen (calls `POST /api/eval/token` directly in incognito with your chosen city, diet, allergens, and budget).
- **Clerk Demo Account:** *(Add your dedicated non-privileged demo email/password here after creating your Clerk production instance — never commit real admin credentials or keys.)*

---

## Test & Evaluation Commands

```bash
# Data-quality audit (120 restaurants, 3,000 dishes, 40 intents)
npm run db:audit

# All unit + integration tests (68 tests, 17 suites)
npm run test:all

# Frontend production build
npm --prefix frontend run build

# Live adversarial security suite (zero LLM keys required)
npm run eval:adversarial -- --base-url=https://YOUR-BACKEND.onrender.com

# Live 40-intent + 6-Hinglish eval suite (sequential, Groq retry-after backoff)
npm run eval -- --base-url=https://YOUR-BACKEND.onrender.com
```

### Latest Measured Results (23 Dec 2026)

| Check | Status |
|---|---|
| `npm run db:audit` | **PASS** (120 restaurants, 3,000 dishes, 40 intents, 0 CSV/JSON mismatches) |
| `npx prisma migrate dev --name init` + `npm run db:seed` | **PASS** on live Neon (`neondb`, `120` restaurants, `3,000` dishes) |
| `npm run test:all` | **PASS** — `68/68` passed (`17/17` suites, `0` failed) |
| `npm --prefix frontend run build` | **PASS** (Vite `6.4.6`, `1715` modules) |
| `evals/adversarial.mjs` *(live Neon Postgres + `/mcp`)* | **PASS** — `15/15` passed (`0` failed, incl. 5× parallel `place_order` race) |
| Live Groq `evals/run.mjs` — **13 unique `intents.json` templates** | **`12/13` (`92.3%`)** — `0` diet/allergen/closed/confirm/`>₹2k`/injection violations (`1.31` avg tools, `19.8s` med, `70,312` tokens; `#12` transient `Connection error.`) |
| Live Groq `evals/run.mjs` — **6 Hinglish cases** | **`6/6` (`100.0%`)** — `0` safety violations (`1.67` avg tools, `23.8s` med, `46,051` tokens) |
| Browser QA (`1280×800` & `390×844`) | **PASS** — real Clerk `<SignIn />`, 0 console errors, live SSE `PLACED → DELIVERED`, `> ₹2,000` second gate, mobile zero overflow |

---

## Deployment Notes (Render Free + Neon Free + Vercel)

- **Frontend:** Deploy `frontend/` to Vercel with `VITE_API_BASE_URL` and `VITE_CLERK_PUBLISHABLE_KEY`.
- **Backend:** Deploy `backend/` to Render Free (Root Directory: `backend`, build `npm ci && npx prisma generate`, start `npm start`, release `npm run db:migrate`).
- **Keep-Alive (stay under Neon's 100 CU-hrs/mo through 31 Jan):** Point an external 10-minute uptime ping at **`GET /health`** (executes **zero DB queries**). Do **not** ping `GET /ready` on a cron — let Neon scale to zero when idle so it stays within its free monthly CU-hour cap.
- **Google OAuth on Clerk Production:** Add your Vercel origin to *Authorized JavaScript origins* and paste Clerk's `Authorized Redirect URI` (`.../v1/oauth_callback`) into Google Cloud Console — never your Express backend URL.

---

## Voice & Hinglish Browser Support

- `SpeechSynthesis` works across modern desktop and mobile browsers.
- `SpeechRecognition` is feature-detected (`window.SpeechRecognition || window.webkitSpeechRecognition`) — best in Chrome/Edge/Safari; Firefox/incognito restrictions degrade gracefully to typed chat.
- Voice transcripts populate the editable composer only and **never** auto-place orders.

---

## Known Limitations

- Dataset contains no ingredient lists, stock flags, or kitchen cross-contamination metadata; allergen filtering relies solely on the dataset's declared tags (`peanut`, `tree_nut`, `gluten`, `soy`, `dairy`, `egg`, `shellfish`).
- External MCP clients can send `confirm_high_value: true` programmatically; HTTP alone cannot cryptographically prove a human clicked a UI button without an out-of-band approval channel.
- CodeRabbit CLI review is pending local sign-in (`coderabbit auth login`).
- Live Neon migration/seed, Clerk OAuth, Render/Vercel deployment, and live Groq 40-intent eval numbers await your API keys.

---

## AI Usage Log

| Tool / Model | How Used | Human Review / Ownership |
|---|---|---|
| Antigravity (multi-agent coding workflow) | Audited v2.0 plan & dataset, queried Context7 official docs (Clerk Core 3, Prisma 7, MCP SDK v1.32, OpenAI/Groq), scaffolded backend/MCP/agent/frontend/tests/evals, ran static & security verification + browser QA | Review every module using [WALKTHROUGH_GUIDE.md](./WALKTHROUGH_GUIDE.md) over your 5-day prep before the 20-minute AI walkthrough; supply your own Neon/Clerk/Groq keys and record live eval output before submitting |
