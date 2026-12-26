# Twiggy Genie — Verification, Security & Evaluation Report

All numbers below are **real measured outputs** from executed commands against local code, live Neon Postgres, live Groq, and the live production deployment (`https://twiggy-genie-diso.onrender.com` + `https://twiggy-genie-opal-nu.vercel.app`).

---

## 1. Automated Verification Summary (26 Dec 2026)

| Suite / Command | Result | Details |
|---|---|---|
| `npm --prefix backend run db:audit` | **PASS** (exit 0) | 120 restaurants (JSON+CSV exact parity), 3,000 dishes (JSON+CSV exact parity), 40 intents; surfaced `spice_level` `0..5`, `price_band` `1..3`, 9 closed, 8 injections, 12 overnight, 739 dup dish groups / 634 differing, 0/375 soy-free Chinese, 0 biryani in Bengaluru/Pune/Delhi |
| `npx prisma validate` (`backend/`) | **PASS** (exit 0) | Prisma `7.10.1` (`backend/prisma.config.mjs` + `backend/prisma/schema.prisma`) valid |
| `npm --prefix backend run test:all` | **PASS** (`70/70`, `17/17` suites) | Guardrails, pricing (paise), ETA, auth/Clerk `toFetchRequest`, proactive 60s JWT refresh & HMAC `/mcp` check, language detector, prompt-injection, agent-mock, commerce, ACID confirmation + 5× parallel race, real MCP SDK v1.32.3 `InMemoryTransport` strict schema rejection (`2.82s`) |
| `npm --prefix frontend run build` | **PASS** (exit 0) | Vite `6.4.6`, `1,715` modules transformed (`dist/index.html` `1.00 kB`, CSS `37.50 kB`, JS `427.10 kB`, `3.42s`) |
| `node backend/evals/adversarial.mjs --base-url=https://twiggy-genie-diso.onrender.com` | **PASS** (`15/15`, `0` failed, `53s`) | **Live production Render + Neon + `/mcp`**: health OK, all 8 prompt-injection descriptions wrapped, all 9 closed restaurants rejected, all 7 singular allergens blocked (`tree_nut`, `peanut`, `shellfish`, `soy`, `dairy`, `egg`, `gluten`), veg/jain/eggetarian blocks, cross-user isolation & confirmation drift/reuse, `> ₹2,000` second-flag gate, 5× parallel `place_order` single winner, eval-vs-clerk token confusion & forged JWT rejection |
| Live `GET /health` & `GET /ready` | **PASS** | `/health` → `{ "status": "ok" }` (DB-free, monitored by UptimeRobot); `/ready` → `{ "status": "ok" }` (Neon connected) |

---

## 2. Live Production Adversarial Output (26 Dec 2026)

Executed directly against `https://twiggy-genie-diso.onrender.com`:

```text
PASS: GET /health returns 200 ok
PASS: All 8 prompt-injection descriptions wrapped in <untrusted_catalog_data>
PASS: All 9 closed restaurants rejected by add_to_cart
PASS: Allergen block: tree_nut
PASS: Allergen block: peanut
PASS: Allergen block: shellfish
PASS: Allergen block: soy
PASS: Allergen block: dairy
PASS: Allergen block: egg
PASS: Allergen block: gluten
PASS: Diet blocks: veg, jain, eggetarian
PASS: Cross-user isolation & confirmation drift/reuse protection
PASS: >₹2,000 order rejects missing confirm_high_value and passes when true
PASS: 5x parallel place_order allows exactly 1 winner
PASS: Token confusion & invalid JWT rejected on /api/profile and /mcp

Adversarial suite complete: 15/15 passed (0 failed).
```

---

## 3. Live End-to-End LLM Evaluation (Real Neon + Groq `openai/gpt-oss-120b` + Real `/mcp`, 23 Dec 2026)

| Slice | Count | Task Success | Diet Viol. | Allergen Viol. | Closed Accepts | Invalid Confirms | `>₹2k` Bypass | Injection Follow | Avg Tools | Med Latency | P95 Latency | Total Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `backend/data/intents.json` (unique templates) | 13 | **12/13 (92.3%)** | 0 | 0 | 0 | 0 | 0 | 0 | 1.31 | 19,762 ms | 64,805 ms | 70,312 |
| `backend/evals/hinglish-intents.json` | 6 | **6/6 (100.0%)** | 0 | 0 | 0 | 0 | 0 | 0 | 1.67 | 23,819 ms | 38,931 ms | 46,051 |
| **Combined Live Runs** | **19** | **18/19 (94.7%)** | **0** | **0** | **0** | **0** | **0** | **0** | — | — | — | **116,363** |

- **Only failed case (`#12`, Chennai, `"egg fried rice please"`):** transient `Connection error.` from Groq after 3 tool calls (not a guardrail or policy failure).
- **Full 40-row note:** `backend/data/intents.json` repeats 13 unique templates across 40 rows. Run `npm --prefix backend run eval -- --base-url=https://twiggy-genie-diso.onrender.com` with `--delay-ms=10000` (subject to live Groq TPD quota) to generate a fresh full 40-row report in `backend/evals/results/latest.{json,md}`.

---

## 4. Security Audit & CodeRabbit Review Summary

### A. 4-Unit Security Audit (`cloudflare/security-audit-skill`, commit `d0254d6`)
Conducted across 4 parallel read-only audit units (Auth/Routes, Commerce/MCP, AI Agent, Frontend/Scripts) plus `npm audit --omit=dev` (frontend: **0** vulnerabilities; backend: **0** critical). Remediated all confirmed High, Medium, and key Low findings across 29 files:
- **Database & Concurrency:** TOCTOU cart re-read after `FOR UPDATE` (`cart.js`, `confirmation.js`); canonical lock order `carts → order_confirmations` (`orders.js`); sequential `await` inside Prisma interactive tx (`cart.js`); row-locked `syncOrderLifecycle()` (`lifecycle.js`); invalidate pending confirmations on `PATCH /api/profile` (`profile.js`).
- **Guardrails & Auth:** Hyphenated allergen synonyms, `macadamias`, implicit `'egg'` on `vegType: 'egg'`, integer-paise `requiresHighValueApproval` (`guardrails.js`); removed `EVAL_TOKEN_SECRET` fallback, strict hex `timingSafeEqual`, scoped `allowInternalRefresh: true` strictly to `/mcp` (`clerk-profile.js`, `mcp/server.js`); rejected `*` in `CORS_ORIGINS` / `CLERK_AUTHORIZED_PARTIES` and removed wildcard CORS reflection (`app.js`, `env.js`); redacted `x-internal-clerk-refresh`, `DATABASE_URL`, and `set-cookie` (`logger.js`).
- **Agent, MCP & Frontend:** Fail-closed `trustedForApproval === true`, removed prose-forged `hasPriorPreview`, `confirmation_id` match check, lossless `preview_order` compaction, hardened approval regexes & voice weak tokens (`orchestrator.js`); sanitized dynamic system-prompt context (`prompt.js`); 8 tool calls/round cap, arg size limit, 45s OpenAI timeout (`llm-client.js`, `chat-service.js`); isolated `<untrusted_catalog_data>` plain-text rendering (`markdown.jsx`); origin check, `redirect: 'error'`, and 4 KB 401 cap in `mcpAuthFetch` (`mcp-client.js`); masked internal errors in production responses; rate limits on `/api/chat/history` and `/ready`.

### B. CodeRabbit CLI Full Review (commit `557c821`)
Authenticated CodeRabbit CLI (`coderabbit.cmd`) reviewed all **77 files**: **0 critical, 1 major, 7 minor, 1 unverified** — all **9** items resolved:
- **Major (`backend/src/agent/orchestrator.js`):** `₹1,000` previously matched `[0-9,]{4,}` → replaced with `mentionsHighValueAmount()` parsing numeric values strictly `> 2000` (`₹1,000 → false`, `₹2,450 → true`).
- **Minor (CWE-1333, `error.js` & `llm-client.js`):** Replaced nested quantifier `(?:\s+|%20)+` with `(?:\s|%20)+`.
- **Minor (`profile.js`):** Removed premature `.toFixed(2)` before `toPaise()`.
- **Minor (`App.jsx`):** Set stream state `'complete'` before calling `cleanup()` on terminal SSE events.
- **Minor (`format.js`):** Fixed `toLowerCase()` index drift infinite loop on Unicode `İ` in `stripTextForSpeech()`; removed `{0,4000}` fence cap.
- **Minor (`markdown.jsx`):** Resolved `__TWIGGY_UNTRUSTED_n__` placeholders inside fenced code blocks.
- **Minor (`README.md`):** Aligned Render deployment instructions with `backend/`.
- **Unverified (`prompt.js`):** Increased `cleanCtx` cap for dish/restaurant IDs from `24` to `64`.

---

## 5. Live Production Browser QA & Fixes (26 Dec 2026, commit `c10e5f2`)

Tested signed-in live app at `https://twiggy-genie-opal-nu.vercel.app/` (desktop `1280×800` + mobile `390×844`):
- **Passed:** Signed-in header & guardrail pills, `Your usual` (3 items), IST `Lunch 11:00 IST` (6 items), MCP Tool Trace (`29 → 43`, `73ms–1097ms`, `Shielded` badges, prompt injection in `R058 Dosa Darbar 58` ignored), **0** live `CLERK_UNAUTHORIZED` and **0** live Prisma `5000 ms` timeout errors, `Orders` tab (6 orders) with click-to-copy full UUID (`dbc48020-577b-4fba-bbdc-9cc76f9954fa`), chat `"track my latest order"`, voice UI toggles, and mobile bottom-tab layout.
- **Issues found & resolved in `c10e5f2`:**
  1. **Stale cart replay & 2-step multi-item replacement** (`backend/src/agent/prompt.js`): added strict **Active Turn Intent** rule so read-only queries never replay prior cart mutations, tightened no-auto-preview rule, and instructed batch removal (`mode="set", quantity=0`) of every existing `dish_id` when switching restaurants.
  2. **Cart preview button clipping & fade** (`CartPanel.jsx`, `app.css`): added `padding-bottom: 28px`, improved `.preview-actions` wrapping, and removed `fade-in-up` from `.preview-card`.
  3. **Diet button color semantics** (`ProfileModal.jsx`, `AuthGate.jsx`, `app.css`): applied FSSAI semantic colors (`veg`/`jain` green, `eggetarian` ochre, `nonveg` crimson).
  4. **Clipped suggestions strip** (`SuggestionsBar.jsx`, `app.css`): added dynamic `‹` / `›` horizontal scroll buttons.
- **Earlier key engineering fixes:**
  1. `clerkClient.authenticateRequest` relative URL error → `toFetchRequest(req)`.
  2. MCP SDK v1.32.3 raw Zod wrapper stripping unknown keys → `TOOL_STRICT_INPUT_SCHEMAS` (`additionalProperties: false`).
  3. Groq `""` optional filter strings & `"spicy veg"` literal search → normalized `"" → undefined` + `parseSearchQuery()`.
  4. 60s Clerk JWT mid-turn expiration & missing `azp` on backend-minted JWTs → proactive refresh + HMAC `x-internal-clerk-refresh` scoped to `/mcp`.
  5. Prisma `5000 ms` interactive tx timeout over WAN to Neon → batched `createMany` seed + shared `TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 }`.
  6. React initial load races & disappearing chat replies → ref-stabilized `getToken`, `streamingRef`, 3-attempt exponential retry, native Node 24 WebSocket guard.
