import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SignJWT } from 'jose';
import { resolveAuthenticatedUser } from '../../src/services/auth.js';
import {
  createTwiggyMcpClient,
  getJwtSecondsRemaining,
} from '../../src/agent/mcp-client.js';
import {
  INTERNAL_CLERK_REFRESH_HEADER,
  findOrCreateClerkUser,
  signInternalClerkToken,
  toFetchRequest,
  verifyClerkRequest,
} from '../../src/services/clerk-profile.js';
import {
  createEvalUserAndToken,
  issueEvalToken,
  verifyEvalToken,
} from '../../src/services/evaluation-auth.js';

const TEST_SECRET = 'unit-test-eval-secret-must-be-at-least-32-bytes-long!';
const SECRET_KEY = new TextEncoder().encode(TEST_SECRET);

describe('evaluation-auth: strict HS256 JWT handling', () => {
  it('issues and verifies valid eval tokens', async () => {
    const token = await issueEvalToken('user-eval-1', {
      secret: TEST_SECRET,
      issuer: 'twiggy-genie',
      audience: 'twiggy-mcp',
      ttlSeconds: 300,
    });
    const verified = await verifyEvalToken(token, {
      secret: TEST_SECRET,
      issuer: 'twiggy-genie',
      audience: 'twiggy-mcp',
    });
    assert.equal(verified.userId, 'user-eval-1');
    assert.equal(verified.authType, 'evaluation');
    assert.ok(verified.jti.length > 0);
  });

  it('rejects tokens with missing/wrong typ, wrong aud, wrong iss, or wrong secret', async () => {
    const wrongTyp = await new SignJWT({ typ: 'access' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('twiggy-genie')
      .setAudience('twiggy-mcp')
      .setSubject('user-1')
      .setJti('jti-1')
      .setExpirationTime('5m')
      .sign(SECRET_KEY);
    await assert.rejects(() =>
      verifyEvalToken(wrongTyp, { secret: TEST_SECRET }),
    );

    const missingTyp = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('twiggy-genie')
      .setAudience('twiggy-mcp')
      .setSubject('user-1')
      .setJti('jti-2')
      .setExpirationTime('5m')
      .sign(SECRET_KEY);
    await assert.rejects(() =>
      verifyEvalToken(missingTyp, { secret: TEST_SECRET }),
    );

    const wrongHeaderTyp = await new SignJWT({ typ: 'eval' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('twiggy-genie')
      .setAudience('twiggy-mcp')
      .setSubject('user-1')
      .setJti('jti-3')
      .setExpirationTime('5m')
      .sign(SECRET_KEY);
    await assert.rejects(() =>
      verifyEvalToken(wrongHeaderTyp, { secret: TEST_SECRET }),
    );

    const missingHeaderTyp = await new SignJWT({ typ: 'eval' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('twiggy-genie')
      .setAudience('twiggy-mcp')
      .setSubject('user-1')
      .setJti('jti-4')
      .setExpirationTime('5m')
      .sign(SECRET_KEY);
    await assert.rejects(() =>
      verifyEvalToken(missingHeaderTyp, { secret: TEST_SECRET }),
    );

    const wrongAud = await issueEvalToken('user-1', {
      secret: TEST_SECRET,
      audience: 'other-service',
    });
    await assert.rejects(() =>
      verifyEvalToken(wrongAud, { secret: TEST_SECRET }),
    );

    const wrongIss = await issueEvalToken('user-1', {
      secret: TEST_SECRET,
      issuer: 'other-issuer',
    });
    await assert.rejects(() =>
      verifyEvalToken(wrongIss, { secret: TEST_SECRET }),
    );

    const valid = await issueEvalToken('user-1', { secret: TEST_SECRET });
    await assert.rejects(() =>
      verifyEvalToken(valid, {
        secret: 'another-completely-different-secret-32-chars-min!',
      }),
    );
  });

  it('creates a brand-new isolated eval user + empty cart every call', async () => {
    const createdRows = [];
    const fakePrisma = {
      user: {
        async create({ data }) {
          const row = {
            id: `eval-uuid-${createdRows.length + 1}`,
            ...data,
          };
          createdRows.push(row);
          return { id: row.id };
        },
      },
    };

    const first = await createEvalUserAndToken(
      { diet: 'jain', allergens: ['Tree Nuts', 'peanuts'], city: 'bangalore', budget: 500 },
      { prisma: fakePrisma, tokenOptions: { secret: TEST_SECRET } },
    );
    const second = await createEvalUserAndToken(
      { diet: 'jain', allergens: ['tree_nut'], city: 'Bengaluru', budget: 500 },
      { prisma: fakePrisma, tokenOptions: { secret: TEST_SECRET } },
    );

    assert.notEqual(first.userId, second.userId);
    assert.equal(createdRows.length, 2);
    assert.equal(createdRows[0].isEvalUser, true);
    assert.equal(createdRows[0].clerkUserId, null);
    assert.equal(createdRows[0].city, 'Bengaluru');
    assert.deepEqual(createdRows[0].allergens, ['tree_nut', 'peanut']);
    assert.deepEqual(createdRows[0].cart, { create: {} });
  });
});

describe('clerk-profile & auth dispatcher: zero fallback between eval and clerk', () => {
  it('routes eval tokens exclusively to eval verification with zero Clerk fallback', async () => {
    let clerkCalled = false;
    const evalUser = { id: 'u-eval-1', isEvalUser: true, diet: 'veg', allergens: [] };
    const fakePrisma = {
      user: {
        async findUnique({ where }) {
          return where.id === 'u-eval-1' ? evalUser : null;
        },
      },
    };

    const validEval = await issueEvalToken('u-eval-1', { secret: TEST_SECRET });
    const resolved = await resolveAuthenticatedUser(
      { headers: { authorization: `Bearer ${validEval}` } },
      {
        prisma: fakePrisma,
        evalTokenOptions: { secret: TEST_SECRET },
        verifyClerkRequest: async () => {
          clerkCalled = true;
          throw new Error('Clerk must never be called for eval token');
        },
      },
    );
    assert.equal(clerkCalled, false);
    assert.equal(resolved.authType, 'evaluation');
    assert.equal(resolved.userId, 'u-eval-1');

    // Tampered eval token with bad signature must fail without calling Clerk.
    const tampered = `${validEval.slice(0, -4)}AAAA`;
    await assert.rejects(
      () =>
        resolveAuthenticatedUser(
          { headers: { authorization: `Bearer ${tampered}` } },
          {
            prisma: fakePrisma,
            evalTokenOptions: { secret: TEST_SECRET },
            verifyClerkRequest: async () => {
              clerkCalled = true;
              return { clerkUserId: 'clerk_1', email: 'a@b.com' };
            },
          },
        ),
      (err) => err.statusCode === 401,
    );
    assert.equal(clerkCalled, false);
  });

  it('routes non-eval tokens exclusively to Clerk with zero eval fallback', async () => {
    let evalCalled = false;
    const clerkUserRow = {
      id: 'u-clerk-1',
      clerkUserId: 'clerk_abc',
      isEvalUser: false,
      email: 'tester@twiggy.app',
    };
    const fakeToken = await new SignJWT({ sub: 'clerk_abc' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setExpirationTime('5m')
      .sign(SECRET_KEY);

    const fakeClerkClient = {
      async authenticateRequest(_req, opts) {
        assert.deepEqual(opts.authorizedParties, ['http://localhost:5173']);
        return {
          isSignedIn: true,
          toAuth: () => ({
            userId: 'clerk_abc',
            sessionClaims: { email: 'tester@twiggy.app' },
          }),
        };
      },
    };
    const fakePrisma = {
      user: {
        async findUnique({ where }) {
          return where.clerkUserId === 'clerk_abc' ? clerkUserRow : null;
        },
      },
    };

    const resolved = await resolveAuthenticatedUser(
      { headers: { authorization: `Bearer ${fakeToken}` } },
      {
        prisma: fakePrisma,
        verifyEvalToken: async () => {
          evalCalled = true;
          throw new Error('Eval verifier must never be called for Clerk token');
        },
        clerkDeps: {
          clerkClient: fakeClerkClient,
          authorizedParties: ['http://localhost:5173'],
        },
      },
    );

    assert.equal(evalCalled, false);
    assert.equal(resolved.authType, 'clerk');
    assert.equal(resolved.userId, 'u-clerk-1');

    // Rejected Clerk token must not fall back to eval verification.
    await assert.rejects(
      () =>
        resolveAuthenticatedUser(
          { headers: { authorization: `Bearer ${fakeToken}` } },
          {
            prisma: fakePrisma,
            verifyEvalToken: async () => {
              evalCalled = true;
              return { userId: 'u-eval-1', jti: 'j', authType: 'evaluation' };
            },
            clerkDeps: {
              clerkClient: {
                async authenticateRequest() {
                  return { isSignedIn: false, reason: 'invalid-token' };
                },
              },
              authorizedParties: ['http://localhost:5173'],
            },
          },
        ),
      (err) => err.statusCode === 401,
    );
    assert.equal(evalCalled, false);
  });

  it('prevents an eval token from binding to a non-eval Clerk user row', async () => {
    const token = await issueEvalToken('u-clerk-row', { secret: TEST_SECRET });
    const fakePrisma = {
      user: {
        async findUnique() {
          return { id: 'u-clerk-row', isEvalUser: false };
        },
      },
    };
    await assert.rejects(
      () =>
        resolveAuthenticatedUser(
          { headers: { authorization: `Bearer ${token}` } },
          { prisma: fakePrisma, evalTokenOptions: { secret: TEST_SECRET } },
        ),
      (err) => err.statusCode === 403,
    );
  });

  it('verifyClerkRequest converts Express IncomingMessage to Fetch Request and works cleanly via DI', async () => {
    const expressLikeReq = {
      method: 'POST',
      url: '/mcp',
      originalUrl: '/api/profile?refresh=1',
      headers: {
        host: 'api.twiggy.local',
        'x-forwarded-proto': 'https, http',
        authorization: 'Bearer clerk.jwt.value',
        'x-custom': ['a', 'b'],
      },
    };
    const converted = toFetchRequest(expressLikeReq);
    assert.ok(converted instanceof Request);
    assert.equal(converted.url, 'https://api.twiggy.local/api/profile?refresh=1');
    assert.equal(converted.method, 'POST');
    assert.equal(converted.headers.get('authorization'), 'Bearer clerk.jwt.value');

    let receivedReq;
    const identity = await verifyClerkRequest(expressLikeReq, {
      clerkClient: {
        async authenticateRequest(req) {
          receivedReq = req;
          return {
            isSignedIn: true,
            toAuth: () => ({ userId: 'user_123', sessionClaims: { email: 'USER@EXAMPLE.COM' } }),
          };
        },
      },
      authorizedParties: ['https://app.twiggy.local'],
    });
    assert.ok(receivedReq instanceof Request);
    assert.equal(receivedReq.url, 'https://api.twiggy.local/api/profile?refresh=1');
    assert.deepEqual(identity, { clerkUserId: 'user_123', email: 'user@example.com' });

    const created = await findOrCreateClerkUser(identity, {
      prisma: {
        user: {
          async findUnique() {
            return null;
          },
          async create({ data }) {
            return { id: 'db-uuid-1', ...data };
          },
        },
      },
    });
    assert.equal(created.isEvalUser, false);
    assert.equal(created.email, 'user@example.com');
    assert.deepEqual(created.cart, { create: {} });
  });

  it('proactively refreshes expiring Clerk JWTs and retries once on expired 401 in MCP client', async () => {
    const expiringToken = await new SignJWT({ sub: 'clerk_abc' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setExpirationTime('10s')
      .sign(SECRET_KEY);
    const freshToken = await new SignJWT({ sub: 'clerk_abc' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setJti('fresh-1')
      .setExpirationTime('5m')
      .sign(SECRET_KEY);
    const secondFreshToken = await new SignJWT({ sub: 'clerk_abc' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setJti('fresh-2')
      .setExpirationTime('5m')
      .sign(SECRET_KEY);

    const remaining = getJwtSecondsRemaining(expiringToken);
    assert.ok(remaining !== null && remaining <= 12);

    let refreshCount = 0;
    const seenAuthHeaders = [];
    let toolCallAttempt = 0;

    const fakeFetch = async (_url, init) => {
      const headers = new Headers(init?.headers ?? {});
      seenAuthHeaders.push(headers.get('authorization'));
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      let parsedBody = {};
      try {
        parsedBody = bodyStr ? JSON.parse(bodyStr) : {};
      } catch {
        parsedBody = {};
      }

      if (parsedBody.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsedBody.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'test', version: '1.0.0' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (parsedBody.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }

      if (parsedBody.method === 'tools/call') {
        toolCallAttempt += 1;
        if (toolCallAttempt === 1) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'CLERK_UNAUTHORIZED',
                message:
                  'Clerk session token is invalid or unauthorized (session-token-expired-refresh-non-eligible-non-get).',
              },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsedBody.id,
            result: { content: [{ type: 'text', text: '{"restaurants":[]}' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: parsedBody.id ?? 0, result: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const client = await createTwiggyMcpClient({
      bearerToken: expiringToken,
      mcpUrl: 'http://localhost:3000/mcp',
      fetchImpl: fakeFetch,
      refreshBearerToken: async () => {
        refreshCount += 1;
        return refreshCount === 1 ? freshToken : secondFreshToken;
      },
    });

    const toolRes = await client.callTool('search_restaurants', { city: 'Bengaluru' });
    await client.close();

    assert.equal(toolRes.isError, false, `Unexpected tool error: ${toolRes.text}`);
    assert.deepEqual(toolRes.data, { restaurants: [] });
    assert.equal(refreshCount, 2);
    assert.equal(seenAuthHeaders[0], `Bearer ${freshToken}`);
    assert.equal(seenAuthHeaders[seenAuthHeaders.length - 1], `Bearer ${secondFreshToken}`);
  });

  it('enforces authorizedParties for external Clerk requests and relaxes azp only on MCP with valid CLERK_SECRET_KEY HMAC', async () => {
    const prevClerkSecret = process.env.CLERK_SECRET_KEY;
    const prevEvalSecret = process.env.EVAL_TOKEN_SECRET;
    process.env.CLERK_SECRET_KEY = '';
    process.env.EVAL_TOKEN_SECRET = TEST_SECRET;
    try {
      const token = 'clerk.backend.refreshed.jwt';
      // Must NOT fall back to EVAL_TOKEN_SECRET when CLERK_SECRET_KEY is unset.
      assert.equal(signInternalClerkToken(token), null);

      process.env.CLERK_SECRET_KEY = 'sk_test_dummy_clerk_secret_for_hmac_unit_test';
      const sig = signInternalClerkToken(token);
      assert.ok(sig && /^[0-9a-f]{64}$/.test(sig));

      const seenOpts = [];
      const fakeClerk = {
        async authenticateRequest(_req, opts) {
          seenOpts.push(opts);
          return {
            isSignedIn: true,
            toAuth: () => ({ userId: 'user_999', sessionClaims: {} }),
          };
        },
      };

      // Forged header must keep authorizedParties enforced strictly.
      await verifyClerkRequest(
        {
          method: 'POST',
          url: '/mcp',
          headers: {
            host: 'localhost:3000',
            authorization: `Bearer ${token}`,
            [INTERNAL_CLERK_REFRESH_HEADER]: 'deadbeef',
          },
        },
        { clerkClient: fakeClerk, authorizedParties: ['http://localhost:5173'], allowInternalRefresh: true },
      );
      assert.deepEqual(seenOpts[0], { authorizedParties: ['http://localhost:5173'] });

      // Valid HMAC on non-MCP route (allowInternalRefresh omitted/false) MUST keep authorizedParties.
      await verifyClerkRequest(
        {
          method: 'POST',
          url: '/api/profile',
          headers: {
            host: 'localhost:3000',
            authorization: `Bearer ${token}`,
            [INTERNAL_CLERK_REFRESH_HEADER]: sig,
          },
        },
        { clerkClient: fakeClerk, authorizedParties: ['http://localhost:5173'] },
      );
      assert.deepEqual(seenOpts[1], { authorizedParties: ['http://localhost:5173'] });

      // Valid server-signed HMAC relaxes azp only when allowInternalRefresh is true (MCP).
      await verifyClerkRequest(
        {
          method: 'POST',
          url: '/mcp',
          headers: {
            host: 'localhost:3000',
            authorization: `Bearer ${token}`,
            [INTERNAL_CLERK_REFRESH_HEADER]: sig,
          },
        },
        { clerkClient: fakeClerk, authorizedParties: ['http://localhost:5173'], allowInternalRefresh: true },
      );
      assert.deepEqual(seenOpts[2], {});
    } finally {
      if (prevClerkSecret === undefined) delete process.env.CLERK_SECRET_KEY;
      else process.env.CLERK_SECRET_KEY = prevClerkSecret;
      if (prevEvalSecret === undefined) delete process.env.EVAL_TOKEN_SECRET;
      else process.env.EVAL_TOKEN_SECRET = prevEvalSecret;
    }
  });
});
