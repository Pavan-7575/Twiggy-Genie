# Twiggy Genie

India AI Open Round 2 — AI Engineer (Build): a production-deployed food-ordering Commerce API, authenticated **Streamable HTTP MCP server** (`/mcp`, exact **8 tools**), and **Genie**, an AI ordering assistant that calls those exact MCP tools with strict server-side dietary, allergen, budget, confirmation, and prompt-injection guardrails.

---

## Live Production URLs

| Component | URL | Notes |
|---|---|---|
| **Web App (Frontend — Vercel Hobby)** | https://twiggy-genie-opal-nu.vercel.app | React 19 + Vite, global CDN (never sleeps) |
| **API Backend (Render Free)** | https://twiggy-genie-diso.onrender.com | Node.js ESM + Express 4 + Neon PostgreSQL |
| **Remote MCP Endpoint** | `https://twiggy-genie-diso.onrender.com/mcp` | Stateless Streamable HTTP (`Bearer` auth, exact 8 tools) |
| **Health Check (Keep-Alive)** | https://twiggy-genie-diso.onrender.com/health | **DB-free** (`200 { status: "ok" }`) — pinged by UptimeRobot |
| **Readiness Check (DB)** | https://twiggy-genie-diso.onrender.com/ready | Queries Neon Postgres connectivity (`3s` cached) |
| **GitHub Repository** | https://github.com/Pavan-7575/Twiggy-Genie | Clean `backend/` + `frontend/` structure |

- **Architecture & Threat Model:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Verification, Security & Eval Report:** [EVAL_REPORT.md](./EVAL_REPORT.md)
- **Frozen Module Contracts:** [CONTRACTS.md](./CONTRACTS.md)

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
├── .github/workflows/    # CI workflow running backend audit, Prisma validate & tests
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

## Step-by-Step: Evaluation Token & MCP Inspector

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

*(In incognito evaluation without signing up, open https://twiggy-genie-opal-nu.vercel.app/ and use **Try Instant Demo**, which calls `POST /api/eval/token` automatically.)*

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

## Step-by-Step: Production Deployment (Render + Vercel + Neon + UptimeRobot)

### 1. Database — Neon PostgreSQL (Free)
1. Create a Neon project and keep both the **pooled** (`DATABASE_URL`) and **direct/unpooled** (`DIRECT_URL`) connection strings.
2. Run migrations (`npm run db:migrate`) and seed (`npm run db:seed`) from `backend/`.

### 2. Backend — Render (Free Web Service)
1. Connect GitHub repo `Pavan-7575/Twiggy-Genie` (branch `main`).
2. Set **Root Directory** to `backend`.
3. **Build Command:** `npm ci && npx prisma generate`
4. **Start Command:** `npm start`
5. Set these **Environment Variables** in Render (**do not** add `VITE_*` variables here):
   - `NODE_ENV` = `production`
   - `DATABASE_URL` = *(Neon pooled URL)*
   - `DIRECT_URL` = *(Neon direct URL — optional if migrating locally only)*
   - `CLERK_PUBLISHABLE_KEY` = `pk_...`
   - `CLERK_SECRET_KEY` = `sk_...`
   - `EVAL_TOKEN_SECRET` = *(random ≥ 32 chars)*
   - `GROQ_API_KEY` = `gsk_...`
   - `PUBLIC_MCP_URL` = `https://twiggy-genie-diso.onrender.com/mcp`
   - `CORS_ORIGINS` = `https://twiggy-genie-opal-nu.vercel.app` *(exact origin, no `*`, no trailing `/`)*
   - `CLERK_AUTHORIZED_PARTIES` = `https://twiggy-genie-opal-nu.vercel.app` *(exact origin, no `*`, no trailing `/`)*
6. Deploy and confirm both endpoints return `ok`:
   - `https://twiggy-genie-diso.onrender.com/health`
   - `https://twiggy-genie-diso.onrender.com/ready`

### 3. Frontend — Vercel (Hobby)
1. Go to https://vercel.com/new and import `Pavan-7575/Twiggy-Genie`.
2. Set **Root Directory** to **`frontend`**.
3. Framework Preset auto-detects **Vite** (`npm run build`, output `dist`).
4. Add **Environment Variables**:
   - `VITE_API_BASE_URL` = `https://twiggy-genie-diso.onrender.com` *(no trailing `/`)*
   - `VITE_CLERK_PUBLISHABLE_KEY` = *(same `pk_...` value as `CLERK_PUBLISHABLE_KEY`)*
5. Click **Deploy** and copy the resulting Vercel URL into Render's `CORS_ORIGINS` and `CLERK_AUTHORIZED_PARTIES` (comma-separate `http://localhost:5173` only if needed for local testing against prod).

### 4. Keep-Alive — UptimeRobot (Free)
Render Free sleeps after 15 minutes of inactivity. To keep the backend warm **without** burning Neon Free compute hours:
1. Create a free **HTTP(s)** monitor at https://uptimerobot.com.
2. Set **URL** to **`https://twiggy-genie-diso.onrender.com/health`** *(use Render's `/health` — NOT Vercel, and NOT `/ready`)*.
3. Set **Monitoring Interval** to **5 minutes** (or 10 minutes).
4. Enable email alerts.
5. **No monitor is required for Vercel** — static CDN frontends never sleep.

### 5. Clerk Production Notes
- Current deployment uses Clerk Core 3 development keys (`pk_test_` / `sk_test_`), which work in incognito via email/OTP (or **Try Instant Demo** with zero signup).
- When upgrading to a Clerk Production instance on a custom domain: configure DNS records, set your own Google OAuth Client ID/Secret with Clerk's `.../v1/oauth_callback` redirect URI, and update `CLERK_*` + `VITE_CLERK_PUBLISHABLE_KEY` across Render & Vercel.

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
| Live Browser QA (`1280×800` & `390×844`) | **PASS** — bugs caught (stale cart replay prompt rule, cart preview clipping, diet color semantics, suggestion scroll buttons) fixed in `c10e5f2` |

---

## Voice & Hinglish Browser Support

- `SpeechSynthesis` works across modern desktop and mobile browsers.
- `SpeechRecognition` is feature-detected (`window.SpeechRecognition || window.webkitSpeechRecognition`) — best in Chrome/Edge/Safari; Firefox/incognito restrictions degrade gracefully to typed chat.
- Voice transcripts populate the editable composer only and **never** auto-place orders.

---

## Known Limitations

- Dataset contains no ingredient lists, stock flags, or kitchen cross-contamination metadata; allergen filtering relies strictly on dataset tags (`peanut`, `tree_nut`, `gluten`, `soy`, `dairy`, `egg`, `shellfish`).
- External MCP clients can send `confirm_high_value: true` programmatically; HTTP alone cannot cryptographically prove a human clicked a UI button without an out-of-band approval channel.
- Clerk currently runs on development keys (`pk_test_` / `sk_test_`) because Clerk Production requires a custom owned domain; Google OAuth in dev can encounter Clerk Protect checks under VPN/WARP IPs, whereas Email OTP and **Try Instant Demo** work cleanly in incognito.
- Dataset gaps (expected): Bengaluru, Pune, and Delhi have 0 biryani dishes; Hyderabad has 0 egg fried rice / Chinese dishes; 0/375 Chinese dishes are soy-free.

---

## Credits & AI Usage Log

| Tool / Resource | How Used |
|---|---|
| Antigravity (multi-agent workflow) | Plan & dataset audit, Context7 official docs checks (Clerk Core 3, Prisma 7, MCP SDK v1.32, OpenAI/Groq), backend/MCP/agent/frontend/tests/evals implementation, security hardening, and live QA |
| [`heydamir/unslop`](https://github.com/heydamir/unslop) (CC BY 4.0) | UI visual refinement pass — calm paper-and-ink palette, refined typography, nested radii, quiet meta tags |
| [`cloudflare/security-audit-skill`](https://github.com/cloudflare/security-audit-skill) | 4-unit parallel security audit guiding remediation commit `d0254d6` |
| CodeRabbit CLI | Automated 77-file code review guiding fixes in commit `557c821` |
