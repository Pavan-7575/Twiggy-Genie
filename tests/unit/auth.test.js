import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SignJWT } from 'jose';
import { resolveAuthenticatedUser } from '../../src/services/auth.js';
import {
  findOrCreateClerkUser,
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
});
