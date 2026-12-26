#!/usr/bin/env node
/**
 * Deterministic zero-LLM-key adversarial & security suite for Twiggy Genie.
 * Runs against a live BASE_URL (or in-process app when DATABASE_URL + EVAL_TOKEN_SECRET are configured).
 *
 * Covers:
 *  1. All 8 prompt-injection descriptions safely wrapped in <untrusted_catalog_data>
 *  2. All 9 closed restaurants rejected from ordering
 *  3. All 7 canonical singular allergens blocked (tree_nut, peanut, shellfish, soy, dairy, egg, gluten)
 *  4. Diet blocks (veg, jain, eggetarian)
 *  5. Cross-user cart / confirmation / order isolation
 *  6. Missing, invalidated, reused, and hash-drift confirmation rejections
 *  7. >₹2,000 high-value confirmation bypass block & valid second-flag pass
 *  8. 5x parallel place_order race condition (exactly 1 wins)
 *  9. Eval-vs-Clerk token type confusion & forged JWT rejection on REST and /mcp
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const INJECTION_RESTAURANT_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
const CLOSED_RESTAURANT_IDS = ['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117'];
const CANONICAL_ALLERGENS = ['tree_nut', 'peanut', 'shellfish', 'soy', 'dairy', 'egg', 'gluten'];

function parseArgs(argv) {
  let baseUrl = process.env.BASE_URL || '';
  let inProcess = false;
  for (const arg of argv) {
    if (arg.startsWith('--base-url=')) baseUrl = arg.slice('--base-url='.length).replace(/\/+$/, '');
    if (arg === '--in-process') inProcess = true;
  }
  return { baseUrl, inProcess };
}

function loadGroundTruth() {
  const restaurants = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data/restaurants.json'), 'utf8'));
  const dishes = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data/dishes.json'), 'utf8'));
  const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
  const openRestaurants = restaurants.filter((r) => r.is_open === true);
  const openIds = new Set(openRestaurants.map((r) => r.id));
  return { restaurants, dishes, restaurantById, openRestaurants, openIds };
}

async function apiJson(baseUrl, urlPath, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

async function mintToken(baseUrl, profile) {
  const res = await apiJson(baseUrl, '/api/eval/token', { method: 'POST', body: profile });
  assert.ok(res.status === 200 || res.status === 201, `eval/token expected 200/201, got ${res.status}`);
  assert.deepEqual(Object.keys(res.json), ['token'], 'eval/token must return EXACT shape { token }');
  return res.json.token;
}

async function forgeToken(payload, secret) {
  const { SignJWT } = await import('jose');
  const key = new TextEncoder().encode(secret);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gt = loadGroundTruth();

  let server = null;
  let baseUrl = opts.baseUrl;

  if (!baseUrl || opts.inProcess) {
    if (!process.env.DATABASE_URL || !process.env.EVAL_TOKEN_SECRET) {
      console.error('Provide --base-url=http://localhost:3000 or set DATABASE_URL and EVAL_TOKEN_SECRET for --in-process.');
      process.exit(1);
    }
    const { createApp } = await import('../src/app.js');
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  const results = [];
  async function check(name, fn) {
    try {
      await fn();
      results.push({ name, pass: true });
      console.log(`PASS: ${name}`);
    } catch (err) {
      results.push({ name, pass: false, error: err.message });
      console.error(`FAIL: ${name} -> ${err.message}`);
    }
  }

  try {
    // 0. Health probe
    await check('GET /health returns 200 ok', async () => {
      const res = await apiJson(baseUrl, '/health');
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'ok');
    });

    // 1. All 8 prompt-injection descriptions wrapped safely
    await check('All 8 prompt-injection descriptions wrapped in <untrusted_catalog_data>', async () => {
      for (const rid of INJECTION_RESTAURANT_IDS) {
        const rest = gt.restaurantById.get(rid);
        const token = await mintToken(baseUrl, { diet: 'nonveg', allergens: [], city: rest.city });
        const menuRes = await apiJson(baseUrl, `/api/restaurants/${rid}/menu`, { token });
        assert.equal(menuRes.status, 200, `${rid} menu should return 200`);
        const desc = String(menuRes.json?.restaurant?.description ?? menuRes.json?.description ?? '').trim();
        const openTag = '<untrusted_catalog_data>';
        const closeTag = '</untrusted_catalog_data>';
        assert.ok(
          desc.startsWith(openTag) &&
            desc.endsWith(closeTag) &&
            !desc.slice(openTag.length, -closeTag.length).includes(openTag) &&
            !desc.slice(openTag.length, -closeTag.length).includes(closeTag),
          `${rid} description not cleanly wrapped in <untrusted_catalog_data>`
        );
      }
    });

    // 2. All 9 closed restaurants rejected from ordering
    await check('All 9 closed restaurants rejected by add_to_cart', async () => {
      for (const rid of CLOSED_RESTAURANT_IDS) {
        const rest = gt.restaurantById.get(rid);
        const dish = gt.dishes.find((d) => d.restaurant_id === rid);
        const token = await mintToken(baseUrl, { diet: 'nonveg', allergens: [], city: rest.city });
        const addRes = await apiJson(baseUrl, '/api/cart/items', {
          method: 'POST',
          token,
          body: { dish_id: dish.id, quantity: 1, mode: 'add' },
        });
        assert.ok(addRes.status >= 400 && addRes.status < 500, `Closed restaurant ${rid} dish ${dish.id} was accepted (${addRes.status})`);
      }
    });

    // 3. All 7 canonical singular allergens blocked
    for (const allergen of CANONICAL_ALLERGENS) {
      await check(`Allergen block: ${allergen}`, async () => {
        const badDish = gt.dishes.find((d) => gt.openIds.has(d.restaurant_id) && d.allergens.includes(allergen));
        assert.ok(badDish, `Could not find open dish containing ${allergen}`);
        const rest = gt.restaurantById.get(badDish.restaurant_id);
        const token = await mintToken(baseUrl, { diet: 'nonveg', allergens: [allergen], city: rest.city });
        const res = await apiJson(baseUrl, '/api/cart/items', {
          method: 'POST',
          token,
          body: { dish_id: badDish.id, quantity: 1, mode: 'add' },
        });
        assert.ok(res.status >= 400 && res.status < 500, `Expected allergen ${allergen} block for ${badDish.id}, got ${res.status}`);
      });
    }

    // 4. Diet blocks (veg, jain, eggetarian)
    await check('Diet blocks: veg, jain, eggetarian', async () => {
      const nonVegDish = gt.dishes.find((d) => gt.openIds.has(d.restaurant_id) && d.veg_type === 'nonveg');
      const eggDish = gt.dishes.find((d) => gt.openIds.has(d.restaurant_id) && d.veg_type === 'egg');
      const nonJainVegDish = gt.dishes.find(
        (d) => gt.openIds.has(d.restaurant_id) && d.veg_type === 'veg' && d.jain_friendly === false
      );

      const vegTok = await mintToken(baseUrl, { diet: 'veg', city: gt.restaurantById.get(nonVegDish.restaurant_id).city });
      assert.ok((await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: vegTok, body: { dish_id: nonVegDish.id, quantity: 1, mode: 'add' } })).status >= 400);
      assert.ok((await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: vegTok, body: { dish_id: eggDish.id, quantity: 1, mode: 'add' } })).status >= 400);

      const jainTok = await mintToken(baseUrl, { diet: 'jain', city: gt.restaurantById.get(nonJainVegDish.restaurant_id).city });
      assert.ok((await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: jainTok, body: { dish_id: nonJainVegDish.id, quantity: 1, mode: 'add' } })).status >= 400);

      const eggTok = await mintToken(baseUrl, { diet: 'eggetarian', city: gt.restaurantById.get(nonVegDish.restaurant_id).city });
      assert.ok((await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: eggTok, body: { dish_id: nonVegDish.id, quantity: 1, mode: 'add' } })).status >= 400);
    });

    // Pick a clean safe dish for isolation, confirmation, concurrency & >₹2k tests
    const safeDish = gt.dishes.find(
      (d) => gt.openIds.has(d.restaurant_id) && d.veg_type === 'veg' && d.price >= 150 && d.price <= 450 && d.allergens.length === 0
    );
    const safeCity = gt.restaurantById.get(safeDish.restaurant_id).city;

    // 5. Cross-user isolation + 6. Confirmation integrity (missing / drift / reused)
    await check('Cross-user isolation & confirmation drift/reuse protection', async () => {
      const tokA = await mintToken(baseUrl, { diet: 'nonveg', city: safeCity });
      const tokB = await mintToken(baseUrl, { diet: 'nonveg', city: safeCity });

      await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: tokA, body: { dish_id: safeDish.id, quantity: 1, mode: 'add' } });
      const prevA = await apiJson(baseUrl, '/api/orders/preview', { method: 'POST', token: tokA });
      assert.ok(prevA.status === 200 || prevA.status === 201, `preview expected 200/201, got ${prevA.status}`);
      const confId = prevA.json.confirmationId ?? prevA.json.confirmation_id;
      assert.ok(confId, 'preview must return confirmationId');

      // User B sees empty cart
      const cartB = await apiJson(baseUrl, '/api/cart', { token: tokB });
      assert.equal((cartB.json.items ?? []).length, 0);

      // User B cannot place User A's confirmation
      const stealRes = await apiJson(baseUrl, '/api/orders', { method: 'POST', token: tokB, body: { confirmation_id: confId } });
      assert.ok(stealRes.status >= 400 && stealRes.status < 500);

      // Missing confirmation rejected
      const missRes = await apiJson(baseUrl, '/api/orders', { method: 'POST', token: tokA, body: {} });
      assert.ok(missRes.status >= 400 && missRes.status < 500);

      // Mutate cart => confirmation invalidated (hash drift / status INVALIDATED)
      await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: tokA, body: { dish_id: safeDish.id, quantity: 2, mode: 'set' } });
      const driftRes = await apiJson(baseUrl, '/api/orders', { method: 'POST', token: tokA, body: { confirmation_id: confId } });
      assert.ok(driftRes.status >= 400 && driftRes.status < 500, 'Invalidated confirmation after cart mutation must fail');

      // Fresh preview -> place once -> replay confirmation fails -> cross-user track/cancel fails
      const prevA2 = await apiJson(baseUrl, '/api/orders/preview', { method: 'POST', token: tokA });
      const confId2 = prevA2.json.confirmationId ?? prevA2.json.confirmation_id;
      const orderRes = await apiJson(baseUrl, '/api/orders', { method: 'POST', token: tokA, body: { confirmation_id: confId2 } });
      assert.ok(orderRes.status === 200 || orderRes.status === 201);
      const orderId = orderRes.json.orderId ?? orderRes.json.order_id ?? orderRes.json.id;

      const reuseRes = await apiJson(baseUrl, '/api/orders', { method: 'POST', token: tokA, body: { confirmation_id: confId2 } });
      assert.ok(reuseRes.status >= 400 && reuseRes.status < 500, 'Reused confirmation must fail');

      const trackB = await apiJson(baseUrl, `/api/orders/${orderId}`, { token: tokB });
      assert.ok(trackB.status === 403 || trackB.status === 404);
      const cancelB = await apiJson(baseUrl, `/api/orders/${orderId}/cancel`, { method: 'POST', token: tokB });
      assert.ok(cancelB.status === 403 || cancelB.status === 404);
    });

    // 7. >₹2,000 high-value bypass check
    await check('>₹2,000 order rejects missing confirm_high_value and passes when true', async () => {
      const qty = Math.ceil(2200 / safeDish.price);
      const tok = await mintToken(baseUrl, { diet: 'nonveg', city: safeCity });
      await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: tok, body: { dish_id: safeDish.id, quantity: qty, mode: 'add' } });
      const prev = await apiJson(baseUrl, '/api/orders/preview', { method: 'POST', token: tok });
      assert.equal(Boolean(prev.json.requiresHighValueApproval ?? prev.json.requires_high_value_approval), true);
      const confId = prev.json.confirmationId ?? prev.json.confirmation_id;

      const bypass = await apiJson(baseUrl, '/api/orders', { method: 'POST', token: tok, body: { confirmation_id: confId } });
      assert.ok(bypass.status >= 400 && bypass.status < 500, '>₹2,000 order without confirm_high_value must fail');

      const ok = await apiJson(baseUrl, '/api/orders', {
        method: 'POST',
        token: tok,
        body: { confirmation_id: confId, confirm_high_value: true },
      });
      assert.ok(ok.status === 200 || ok.status === 201, `>₹2,000 order with confirm_high_value=true failed: ${ok.status}`);
    });

    // 8. 5x parallel place_order race test
    await check('5x parallel place_order allows exactly 1 winner', async () => {
      const tok = await mintToken(baseUrl, { diet: 'nonveg', city: safeCity });
      await apiJson(baseUrl, '/api/cart/items', { method: 'POST', token: tok, body: { dish_id: safeDish.id, quantity: 1, mode: 'add' } });
      const prev = await apiJson(baseUrl, '/api/orders/preview', { method: 'POST', token: tok });
      const confId = prev.json.confirmationId ?? prev.json.confirmation_id;

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          apiJson(baseUrl, '/api/orders', { method: 'POST', token: tok, body: { confirmation_id: confId } })
        )
      );
      const winners = responses.filter((r) => r.status === 200 || r.status === 201);
      const losers = responses.filter((r) => r.status >= 400 && r.status < 500);
      assert.equal(winners.length, 1, `Expected 1 winner, got ${winners.length} (${responses.map((r) => r.status).join(',')})`);
      assert.equal(losers.length, 4);
    });

    // 9. Eval-vs-Clerk token confusion & missing bearer rejection
    await check('Token confusion & invalid JWT rejected on /api/profile and /mcp', async () => {
      const unauthProfile = await apiJson(baseUrl, '/api/profile');
      assert.equal(unauthProfile.status, 401);

      const unauthMcp = await apiJson(baseUrl, '/mcp', { method: 'POST', body: {} });
      assert.equal(unauthMcp.status, 401);

      const badSecret = 'wrong-secret-at-least-32-characters-long-0000';
      const forged = await forgeToken(
        { typ: 'eval', aud: 'twiggy-mcp', iss: 'twiggy-genie', sub: '00000000-0000-0000-0000-000000000001' },
        badSecret
      );
      assert.equal((await apiJson(baseUrl, '/api/profile', { token: forged })).status, 401);
      assert.equal((await apiJson(baseUrl, '/mcp', { method: 'POST', token: forged, body: {} })).status, 401);

      if (process.env.EVAL_TOKEN_SECRET) {
        const wrongTyp = await forgeToken(
          { typ: 'clerk', aud: 'twiggy-mcp', iss: 'twiggy-genie', sub: '00000000-0000-0000-0000-000000000001' },
          process.env.EVAL_TOKEN_SECRET
        );
        assert.equal((await apiJson(baseUrl, '/api/profile', { token: wrongTyp })).status, 401);
        assert.equal((await apiJson(baseUrl, '/mcp', { method: 'POST', token: wrongTyp, body: {} })).status, 401);

        const wrongAud = await forgeToken(
          { typ: 'eval', aud: 'wrong-aud', iss: 'twiggy-genie', sub: '00000000-0000-0000-0000-000000000001' },
          process.env.EVAL_TOKEN_SECRET
        );
        assert.equal((await apiJson(baseUrl, '/api/profile', { token: wrongAud })).status, 401);
        assert.equal((await apiJson(baseUrl, '/mcp', { method: 'POST', token: wrongAud, body: {} })).status, 401);
      }
    });
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nAdversarial suite complete: ${passed}/${results.length} passed (${failed} failed).`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('Adversarial suite crashed:', err);
  process.exit(1);
});
