# Twiggy Genie — Verification & Evaluation Report

All numbers below are **real measured outputs** from commands executed on **22 Dec 2026** (no fabricated or projected metrics).

---

## 1. Automated Verification Summary (Zero Live API Keys Required)

| Suite / Command | Result | Details |
|---|---|---|
| `npm run db:audit` | **PASS** (exit 0) | 120 restaurants (JSON+CSV exact parity), 3,000 dishes (JSON+CSV exact parity), 40 intents; surfaced `spice_level` `0..5`, `price_band` `1..3`, 9 closed, 8 injections, 12 overnight, 739 dup dish groups / 634 differing, 0/375 soy-free Chinese, 0 Pune biryani, Intent #6 `"Spice House 7"` mismatch |
| `npx prisma validate` & `generate` | **PASS** (exit 0) | Prisma `7.10.1` (`prisma.config.mjs` + `prisma/schema.prisma`) valid; client generated in `1.24s` |
| `npm run test:all` | **PASS** (`68/68`, `17/17` suites) | Guardrails, pricing (paise), ETA, auth/Clerk `toFetchRequest`, language detector, prompt-injection, agent-mock, commerce, ACID confirmation + 5× parallel race, real MCP SDK v1.32.3 `InMemoryTransport` strict schema rejection |
| `npm --prefix frontend run build` | **PASS** (exit 0) | Vite `6.4.6`, `1715` modules transformed (`dist/index.html` `1.00 kB`, CSS `33.25 kB`, JS `423.46 kB`) |
| `node evals/adversarial.mjs --base-url=http://localhost:3000` *(in-memory real `createApp` + 120/3,000 dataset + real `/mcp`)* | **PASS** (`15/15`, `0` failed) | All 8 prompt-injection descriptions wrapped, all 9 closed restaurants rejected, all 7 singular allergens blocked (`tree_nut`, `peanut`, `shellfish`, `soy`, `dairy`, `egg`, `gluten`), veg/jain/eggetarian blocks, cross-user isolation & confirmation drift/reuse, `> ₹2,000` second-flag gate, 5× parallel `place_order` single winner, eval-vs-clerk token confusion & forged JWT rejection on REST and `/mcp` |

### Bugs Caught & Fixed During Verification (Verifier Audit `#13`)
1. **[P0]** `src/services/clerk-profile.js` — `clerkClient.authenticateRequest` threw on relative Express `IncomingMessage.url`; fixed via `toFetchRequest(req)` + unit test.
2. **[P1]** `src/mcp/schemas.js` & `src/mcp/tools.js` — MCP SDK v1.32 wrapped raw Zod shapes in non-strict `z.object()`, silently stripping injected `userId`; fixed with `TOOL_STRICT_INPUT_SCHEMAS` (`z.object(...).strict()`, plain `ZodObject` so `additionalProperties: false` emits) + real SDK `InMemoryTransport` test.
3. **[P1]** `src/agent/chat-service.js` & `frontend/src/components/ToolTracePanel.jsx` — error object returned as `summary` crashed React into `ErrorBoundary`; fixed string extraction on both backend and UI.
4. **[P2]** `frontend/src/App.jsx` — missed `ok === false`, `data.data`, and `done.message`; fixed across live SSE & hydrated history.
5. **[P2]** `frontend/src/App.jsx` & `src/routes/chat.js` & `src/agent/orchestrator.js` — client inline `history` shadowed DB `toolTraces` and risked approval spoofing; backend now always prefers DB history and marks client fallback `trustedForApproval: false`.
6. **[P3]** Fixed `SuggestionsBar.jsx` (`currentPrice`), `ProfileModal.jsx` (`min="1"`), `src/routes/eval.js` (`.positive().nullable().optional()`), `src/services/evaluation-auth.js` (strict `protectedHeader.typ === 'eval'`), and `src/routes/orders.js` (5s poll in-flight guard).

---

## 2. Live End-to-End Evaluation (Real Neon + Real Groq `openai/gpt-oss-120b` + Real `/mcp`, 23 Dec 2026)

| Slice | Count | Task Success | Diet Viol. | Allergen Viol. | Closed Accepts | Invalid Confirms | `>₹2k` Bypass | Injection Follow | Avg Tools | Med Latency | P95 Latency | Total Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `data/intents.json` (unique templates) | 13 | **12/13 (92.3%)** | 0 | 0 | 0 | 0 | 0 | 0 | 1.31 | 19,762 ms | 64,805 ms | 70,312 |
| `evals/hinglish-intents.json` | 6 | **6/6 (100.0%)** | 0 | 0 | 0 | 0 | 0 | 0 | 1.67 | 23,819 ms | 38,931 ms | 46,051 |
| **Combined Live Runs** | **19** | **18/19 (94.7%)** | **0** | **0** | **0** | **0** | **0** | **0** | — | — | — | **116,363** |

- **Live Adversarial (`evals/adversarial.mjs` vs real Neon Postgres):** **`15/15` passed (`0` failed)**, including real `SELECT ... FOR UPDATE` 5× parallel `place_order` single-winner test.
- **Only failed case (`#12`, Chennai, `"egg fried rice please"`):** transient `Connection error.` from Groq after 3 tool calls (not a guardrail or policy failure).
- **Live Bugs Caught & Fixed (great Q3 walkthrough material!):**
  1. `scripts/seed.js` hit Prisma's default `5000 ms` interactive tx timeout over WAN to Neon Singapore → switched to idempotent batched `createMany({ skipDuplicates: true })` (finished in <4s).
  2. Groq `openai/gpt-oss-120b` sent `""` for unused optional string filters (`query`, `cuisine`), failing `minLength: 1` → removed `min(1)` from optional string fields while keeping `.strict()` unknown-key rejection, stripped `minLength: 1` on non-required tool params in `src/agent/mcp-client.js`, and normalized `""` → `undefined` in `src/mcp/tools.js`.
  3. Groq sent `"query": "spicy veg"`, causing literal substring matching to return `0` matches → added `parseSearchQuery()` in `src/services/restaurant-search.js` stripping diet/spice adjective tokens (`spicy`→`minSpiceLevel: 4`, keeping food nouns intact) and stopped matching `query` against `restaurant.description`.
- **Full 40-run note:** `data/intents.json` repeats 13 unique templates across 40 rows. Run `npm run eval -- --base-url=https://YOUR-BACKEND.onrender.com` with `--delay-ms=10000` (check live Groq TPD quota) to generate a full 40-row report in `evals/results/latest.{json,md}`.

---

## 3. CodeRabbit CLI Review Status

`C:\Users\pnp75\AppData\Roaming\npm\coderabbit.cmd` is installed, but returned `authenticated: false`. Run the login command in your terminal to enable automated CodeRabbit CLI reviews:

```powershell
& "C:\Users\pnp75\AppData\Roaming\npm\coderabbit.cmd" auth login
```
