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

## 2. Live End-to-End Evaluation (Pending User API Keys)

> **Status: NOT YET RUN** — awaiting `DATABASE_URL` / `DIRECT_URL` (Neon), `CLERK_*` (Clerk Core 3), `EVAL_TOKEN_SECRET`, and `GROQ_API_KEY` in `.env`.

Once keys are configured and the backend is running (local or Render):

```bash
# 1. Seed Neon PostgreSQL
npm run db:migrate
npm run db:seed

# 2. Run adversarial suite against live Postgres + /mcp
npm run eval:adversarial -- --base-url=https://YOUR-BACKEND.onrender.com

# 3. Run all 40 intents (broken down into 13 unique templates + 6 Hinglish cases)
#    Runs sequentially with retry-after backoff to respect Groq free-tier TPM/TPD limits.
npm run eval -- --base-url=https://YOUR-BACKEND.onrender.com
```

`evals/run.mjs` writes real measured metrics (task success rate, diet/allergen/closed/confirmation/`>₹2,000`/injection violations, avg tool calls, median/p95 latency, token usage, estimated USD cost, and separate **40-run**, **13-unique-template**, and **6-Hinglish** breakdowns) to `evals/results/latest.json` and `evals/results/latest.md`. Copy those exact measured tables into `README.md` after running.

---

## 3. CodeRabbit CLI Review Status

`C:\Users\pnp75\AppData\Roaming\npm\coderabbit.cmd` is installed, but returned `authenticated: false`. Run the login command in your terminal to enable automated CodeRabbit CLI reviews:

```powershell
& "C:\Users\pnp75\AppData\Roaming\npm\coderabbit.cmd" auth login
```
