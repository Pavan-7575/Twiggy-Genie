# Twiggy Genie

India AI Open Round 2 — AI Engineer (Build): a food-ordering Commerce API, authenticated **Streamable HTTP MCP server** (`/mcp`, exact **8 tools**), and **Genie**, an AI ordering assistant that calls those exact MCP tools with strict server-side dietary, allergen, budget, confirmation, and prompt-injection guardrails.

---

## Live Production URLs

| Component | URL | Notes |
|---|---|---|
| **Web App (Frontend — Vercel)** | https://twiggy-genie-opal-nu.vercel.app | React 19 + Vite, global CDN |
| **API Backend (Render)** | https://twiggy-genie-diso.onrender.com | Node.js ESM + Express 4 + Neon PostgreSQL |
| **Remote MCP Endpoint** | `https://twiggy-genie-diso.onrender.com/mcp` | Stateless Streamable HTTP (`Bearer` auth, exact 8 tools) |
| **Health Check** | https://twiggy-genie-diso.onrender.com/health | **DB-free** (`200 { status: "ok" }`) |
| **Readiness Check (DB)** | https://twiggy-genie-diso.onrender.com/ready | Verifies Neon Postgres connectivity (`3s` cached) |
| **GitHub Repository** | https://github.com/Pavan-7575/Twiggy-Genie | Clean `backend/` + `frontend/` structure |

- **Architecture & Threat Model:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Verification, Security & Eval Report:** [EVAL_REPORT.md](./EVAL_REPORT.md)
- **Frozen Module Contracts:** [CONTRACTS.md](./CONTRACTS.md)

---

## System Architecture

![Twiggy Genie System Architecture](./.github/assets/system-architecture.jpg)

---

## How It Works (End-to-End Workflow)

![Twiggy Genie End-to-End Ordering & Safety Workflow](./.github/assets/ordering-workflow.jpg)

---

## Authentication & Guardrails

![Twiggy Genie Auth Isolation & Server-Side Guardrails](./.github/assets/auth-security-flow.jpg)

---

## Repository Structure

```text
Twiggy-Genie/
├── backend/              # Express 4 API, Prisma 7 + Neon DB, /mcp server (8 tools), Genie agent, tests, evals
│   ├── data/             # Seed dataset (120 restaurants, 3,000 dishes, 40 intents — JSON + CSV)
│   ├── evals/            # Live adversarial security suite + 40-intent & Hinglish eval runner
│   ├── prisma/           # Prisma 7 schema & migrations
│   ├── scripts/          # Data audit & idempotent batched seed scripts
│   ├── src/              # agent/, config/, db/, mcp/, middleware/, routes/, services/, utils/
│   ├── tests/            # 17 suites (70 unit + integration tests)
│   └── .env.example      # Backend environment variable template (placeholders only)
├── frontend/             # React 19 + Vite 6 SPA (Clerk Core 3, SSE chat, trace, cart, voice, live tracking)
│   └── src/              # components/, hooks/, lib/, styles/
├── .github/
│   ├── assets/           # Architecture, workflow, and security diagrams
│   └── workflows/        # CI workflow running backend audit, Prisma validate & tests
├── ARCHITECTURE.md
├── CONTRACTS.md
├── EVAL_REPORT.md
└── README.md
```

---

## Feature Status Matrix

| Requirement | Status | Notes |
|---|---|---|
| **M1** Auth & profile (Clerk Core 3 + per-user isolation) | Live & Verified | `@clerk/react@^6` (`<Show>`), `@clerk/express@^2` (`toFetchRequest`), isolated `POST /api/eval/token`, incognito **Try Instant Demo** launcher, proactive 60s JWT mid-turn refresh |
| **M2** Commerce API (search, filters, ETA, menu, cart, lifecycle) | Live & Verified | Fixed ₹0 delivery fee, `city_centroid_estimate`, `is_open` enforcement (`open_hours` informational), restart-safe `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (`0-20-40-80-160s`) |
| **M3** Remote MCP server (`/mcp`, exact 8 tools) | Live & Verified | `@modelcontextprotocol/sdk@1.32.3` stateless Streamable HTTP, strict `.strict()` Zod schemas (`additionalProperties: false`), verified via `InMemoryTransport` & live HTTPS |
| **M4** Genie agent (real MCP client, multi-turn, preview-first) | Live & Verified | Connects to `/mcp` via `StreamableHTTPClientTransport`, single clarifying Q on ambiguity, active-turn intent guard, batch cart swaps, DB-authoritative `tool_traces` |
| **M5** Hard guardrails in code | Live & Verified (**15/15** prod adversarial pass) | Singular canonical `tree_nut` + 6 other allergens, `veg`/`jain`/`eggetarian`/`nonveg`, `> ₹2,000` second confirmation, `<untrusted_catalog_data>` delimiters, 5× parallel `place_order` single winner |
| **M6** End-to-end eval harness (`backend/evals/run.mjs`) | Verified Live (`12/13` templates + `6/6` Hinglish) | Sequential runner for all 40 `backend/data/intents.json` + 6 Hinglish cases with `retry-after` backoff |
| **G1** Streaming chat + readable tool trace | Live & Browser-Verified | SSE `token`, `tool_start`, `tool_result`, `cart_updated`, `preview_ready`, `order_placed`, `done`, `error` |
| **G2** Preference memory (`"Your usual"`) | Live & Verified | `GET /api/preferences/usuals` aggregates real past non-cancelled orders per user |
| **G3** Live order tracking pushed via SSE | Live & Browser-Verified | `GET /api/orders/:id/stream` (5s in-flight-guarded poll, 15s `: keepalive`, `Last-Event-ID`, click-to-copy full Order ID) |
| **Bonus:** Voice in/out | Live & Browser-Verified | Browser Web Speech API (`en-IN`/`hi-IN`), editable transcript, echo lockout, typed chat fallback |
| **Bonus:** Hinglish | Live & Unit-Verified | Offline 2-stage Devanagari + Romanized Hinglish detector (`backend/src/agent/language.js`), canonical tool args |
| **Bonus:** Time-of-day suggestions | Live & Browser-Verified | Pure IST clock meal slots (`backend/src/services/suggestions.js`), filtered per user by city/diet/allergens/open status & ranked by meal-slot match → order count → dish rating |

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

## Evaluation Token & MCP Inspector

`POST /api/eval/token` creates a **brand-new isolated evaluation user** and empty cart on every call, returning `{ "token": "..." }` (HTTP 201):

```bash
curl -s -X POST https://twiggy-genie-diso.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use that token as `Authorization: Bearer <token>` against:
- REST API: `https://twiggy-genie-diso.onrender.com/api/...`
- Remote MCP server: `https://twiggy-genie-diso.onrender.com/mcp`

Test directly in **MCP Inspector**:

```bash
npx @modelcontextprotocol/inspector --server-url https://twiggy-genie-diso.onrender.com/mcp
```

*(In incognito evaluation without signing up, open https://twiggy-genie-opal-nu.vercel.app/ and click **Try Instant Demo**, which calls `POST /api/eval/token` automatically.)*

---

## Step-by-Step: Local Setup

**Prerequisites:** Node.js `>= 20.9.0` (tested on `v24.18.0`), Neon PostgreSQL project, Clerk Core 3 application, Groq API key.

### Step 1 — Clone & install dependencies
```bash
git clone https://github.com/Pavan-7575/Twiggy-Genie.git
cd Twiggy-Genie
npm --prefix backend install
npm --prefix frontend install
```

### Step 2 — Configure environment variables
1. **Backend (`backend/.env`):** copy `backend/.env.example` to `backend/.env` and fill in your values (never commit `.env`):
   ```env
   PORT=3000
   NODE_ENV=development
   CORS_ORIGINS=http://localhost:5173
   PUBLIC_MCP_URL=http://localhost:3000/mcp
   CLERK_AUTHORIZED_PARTIES=http://localhost:5173

   DATABASE_URL="postgresql://USER:PASSWORD@ENDPOINT-pooler.REGION.aws.neon.tech/DBNAME?sslmode=require"
   DIRECT_URL="postgresql://USER:PASSWORD@ENDPOINT.REGION.aws.neon.tech/DBNAME?sslmode=require"

   CLERK_PUBLISHABLE_KEY="pk_test_..."
   CLERK_SECRET_KEY="sk_test_..."
   EVAL_TOKEN_SECRET="<min-32-char-random-secret>"
   GROQ_API_KEY="gsk_..."
   ```
   Generate `EVAL_TOKEN_SECRET`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```
2. **Frontend (`frontend/.env`):** create `frontend/.env` with **`VITE_` variables only** (never put secrets in `VITE_*`):
   ```env
   VITE_API_BASE_URL=http://localhost:3000
   VITE_CLERK_PUBLISHABLE_KEY="pk_test_..."
   ```

### Step 3 — Audit dataset, validate Prisma 7 schema, migrate & seed Neon
```bash
npm --prefix backend run db:audit
cd backend
npx prisma validate
npx prisma generate
npm run db:migrate
npm run db:seed
cd ..
```

### Step 4 — Start backend & frontend locally
```bash
# Terminal 1 — Backend API + /mcp (http://localhost:3000)
npm --prefix backend start

# Terminal 2 — Frontend SPA (http://localhost:5173)
npm --prefix frontend run dev
```

*(Tip on Windows/Node 24: prefer `npm --prefix backend start` over `--watch` if file-watch restarts interrupt active SSE streams.)*

---

## Test, Security & Evaluation Commands

```bash
# 1. Data-quality audit (120 restaurants, 3,000 dishes, 40 intents)
npm --prefix backend run db:audit

# 2. Validate Prisma 7 schema
cd backend && npx prisma validate && cd ..

# 3. Run all unit & integration tests (70 tests, 17 suites)
npm --prefix backend run test:all

# 4. Build frontend production bundle
npm --prefix frontend run build

# 5. Live adversarial security suite (zero LLM keys required)
node backend/evals/adversarial.mjs --base-url=https://twiggy-genie-diso.onrender.com

# 6. Live 40-intent + 6-Hinglish eval suite (sequential, Groq retry-after backoff)
npm --prefix backend run eval -- --base-url=https://twiggy-genie-diso.onrender.com
```

### Latest Verified Results (26 Dec 2026)

| Check | Status |
|---|---|
| `npm --prefix backend run db:audit` | **PASS** — 120 restaurants, 3,000 dishes, 40 intents, 0 CSV/JSON mismatches |
| `npx prisma validate` (`backend/`) | **PASS** — Prisma `7.10.1` valid |
| `npm --prefix backend run test:all` | **PASS** — `70/70` passed (`17/17` suites, `0` failed) |
| `npm --prefix frontend run build` | **PASS** — Vite `6.4.6`, `1,715` modules (`dist/assets/index-Bm8yUDX7.js` `427.10 kB`, CSS `37.50 kB`) |
| `evals/adversarial.mjs` *(live Render + Neon + `/mcp`)* | **PASS** — `15/15` passed (`0` failed, incl. 5× parallel `place_order` race, all 8 injections, all 9 closed restaurants, all 7 singular allergens) |
| Live Groq `evals/run.mjs` — **13 unique templates** *(23 Dec 2026)* | **`12/13` (`92.3%`)** — `0` safety violations (`#12` transient Groq `Connection error.`) |
| Live Groq `evals/run.mjs` — **6 Hinglish cases** *(23 Dec 2026)* | **`6/6` (`100.0%`)** — `0` safety violations |
| Security Audit (`cloudflare/security-audit-skill`) | **PASS** — 4 parallel read-only audit units, all High/Medium/key Low findings remediated (`d0254d6`) |
| CodeRabbit CLI Review (`77` files) | **PASS** — `0` critical, `1` major, `7` minor, `1` unverified — all `9` fixed (`557c821`) |
| Live Browser QA (`1280×800` & `390×844`) | **PASS** — verified live with fixes pushed in `c10e5f2` |

---

## Voice & Hinglish Browser Support

- `SpeechSynthesis` works across modern desktop and mobile browsers.
- `SpeechRecognition` is feature-detected (`window.SpeechRecognition || window.webkitSpeechRecognition`) — best in Chrome/Edge/Safari; Firefox/incognito restrictions degrade gracefully to typed chat.
- Voice transcripts populate the editable composer only and **never** auto-place orders.
