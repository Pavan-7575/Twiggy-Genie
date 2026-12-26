/**
 * Centralized environment configuration with safe defaults so unit tests can
 * run without a live `.env`, plus strict runtime checks via `requireEnv()` and
 * `assertServerEnv()`.
 */

/**
 * Parse an integer environment variable with a safe fallback.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {{ min?: number, max?: number }} [bounds]
 * @returns {number}
 */
function parseIntEnv(raw, fallback, bounds = {}) {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  if (bounds.min !== undefined && parsed < bounds.min) {
    return bounds.min;
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    return bounds.max;
  }
  return parsed;
}

/**
 * Parse a finite floating-point environment variable with a safe fallback.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @returns {number}
 */
function parseNumberEnv(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const parsed = Number(String(raw));
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Parse a comma-separated environment list into trimmed non-empty strings.
 * @param {string | undefined} raw
 * @param {string[]} fallback
 * @returns {string[]}
 */
function parseCsvEnv(raw, fallback) {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return [...fallback];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Read current config snapshot from `process.env` (also exposed via live
 * getters on `config` so tests can mutate `process.env` cleanly).
 */
function buildConfig() {
  const port = parseIntEnv(process.env.PORT, 3000, { min: 1, max: 65535 });
  const nodeEnv = process.env.NODE_ENV || 'development';
  const trustProxyRaw = process.env.TRUST_PROXY;
  const trustProxy =
    trustProxyRaw === undefined || trustProxyRaw === ''
      ? 1
      : trustProxyRaw === 'false' || trustProxyRaw === '0'
        ? false
        : trustProxyRaw === 'true'
          ? 1
          : Number.isInteger(Number(trustProxyRaw))
            ? Number(trustProxyRaw)
            : trustProxyRaw;
  const corsOrigins = parseCsvEnv(process.env.CORS_ORIGINS, [
    'http://localhost:5173',
  ]);
  const clerkAuthorizedParties = parseCsvEnv(
    process.env.CLERK_AUTHORIZED_PARTIES,
    corsOrigins,
  );

  return {
    port,
    nodeEnv,
    trustProxy,
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    logLevel: process.env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info'),
    corsOrigins,
    publicMcpUrl: process.env.PUBLIC_MCP_URL || `http://localhost:${port}/mcp`,

    databaseUrl: process.env.DATABASE_URL || '',
    directUrl:
      process.env.DATABASE_URL_UNPOOLED ||
      (process.env.DIRECT_URL &&
      !process.env.DIRECT_URL.includes('ENDPOINT.REGION.aws.neon.tech')
        ? process.env.DIRECT_URL
        : '') ||
      process.env.DATABASE_URL ||
      '',

    clerkPublishableKey: process.env.CLERK_PUBLISHABLE_KEY || '',
    clerkSecretKey: process.env.CLERK_SECRET_KEY || '',
    clerkAuthorizedParties,

    evalTokenSecret: process.env.EVAL_TOKEN_SECRET || '',
    evalTokenTtlSeconds: parseIntEnv(process.env.EVAL_TOKEN_TTL_SECONDS, 86400, {
      min: 60,
      max: 604800,
    }),
    evalTokenIssuer: process.env.EVAL_TOKEN_ISSUER || 'twiggy-genie',
    evalTokenAudience: process.env.EVAL_TOKEN_AUDIENCE || 'twiggy-mcp',

    deliveryFeeInr: parseNumberEnv(process.env.DELIVERY_FEE_INR, 0),
    highValueThresholdInr: parseNumberEnv(
      process.env.HIGH_VALUE_THRESHOLD_INR,
      2000,
    ),
    confirmationTtlSeconds: parseIntEnv(
      process.env.CONFIRMATION_TTL_SECONDS,
      300,
      { min: 30, max: 3600 },
    ),
    lifecycleAcceptedSeconds: parseIntEnv(
      process.env.LIFECYCLE_ACCEPTED_SECONDS,
      20,
      { min: 1 },
    ),
    lifecyclePreparingSeconds: parseIntEnv(
      process.env.LIFECYCLE_PREPARING_SECONDS,
      40,
      { min: 2 },
    ),
    lifecycleOutForDeliverySeconds: parseIntEnv(
      process.env.LIFECYCLE_OUT_FOR_DELIVERY_SECONDS,
      80,
      { min: 3 },
    ),
    lifecycleDeliveredSeconds: parseIntEnv(
      process.env.LIFECYCLE_DELIVERED_SECONDS,
      160,
      { min: 4 },
    ),

    groqApiKey: process.env.GROQ_API_KEY || '',
    groqBaseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    groqFallbackModel: process.env.GROQ_FALLBACK_MODEL || 'openai/gpt-oss-20b',
    groqInputCostPerM: parseNumberEnv(process.env.GROQ_INPUT_COST_PER_M, 0),
    groqOutputCostPerM: parseNumberEnv(process.env.GROQ_OUTPUT_COST_PER_M, 0),
  };
}

/** @type {ReturnType<typeof buildConfig>} */
export const config = {};

for (const key of Object.keys(buildConfig())) {
  Object.defineProperty(config, key, {
    enumerable: true,
    configurable: true,
    get() {
      return buildConfig()[key];
    },
  });
}

/**
 * Retrieve a required environment variable or throw a clear error naming it.
 * @param {string} name
 * @param {string} [reason]
 * @returns {string}
 */
export function requireEnv(name, reason) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    const suffix = reason ? ` (${reason})` : '';
    throw new Error(`Missing required environment variable: ${name}${suffix}`);
  }
  return value.trim();
}

/**
 * Verify that critical placeholder values are not used as secrets.
 * @param {string} value
 * @returns {boolean}
 */
function isPlaceholderValue(value) {
  return /^(REPLACE_WITH|YOUR_|gsk_YOUR_|pk_test_YOUR_|sk_test_YOUR_)/i.test(
    value.trim(),
  );
}

/**
 * Validate required runtime secrets before starting the HTTP server.
 * Throws a single descriptive Error listing all missing or invalid keys.
 *
 * @param {{ requireClerk?: boolean, requireGroq?: boolean }} [options]
 * @returns {ReturnType<typeof buildConfig>}
 */
export function assertServerEnv(options = {}) {
  const { requireClerk = false, requireGroq = false } = options;
  const errors = [];

  const databaseUrl = process.env.DATABASE_URL?.trim() || '';
  if (!databaseUrl) {
    errors.push('DATABASE_URL is required for Neon PostgreSQL runtime access.');
  }

  const evalSecret = process.env.EVAL_TOKEN_SECRET?.trim() || '';
  if (!evalSecret || isPlaceholderValue(evalSecret)) {
    errors.push(
      'EVAL_TOKEN_SECRET is required and must not be a placeholder value.',
    );
  } else if (evalSecret.length < 32) {
    errors.push('EVAL_TOKEN_SECRET must be at least 32 characters long.');
  }

  if (requireClerk || config.isProduction) {
    const clerkSecret = process.env.CLERK_SECRET_KEY?.trim() || '';
    if (!clerkSecret || isPlaceholderValue(clerkSecret)) {
      errors.push('CLERK_SECRET_KEY is required in this environment.');
    }
    const clerkPub = process.env.CLERK_PUBLISHABLE_KEY?.trim() || '';
    if (!clerkPub || isPlaceholderValue(clerkPub)) {
      errors.push('CLERK_PUBLISHABLE_KEY is required in this environment.');
    }
  }

  if (requireGroq) {
    const groqKey = process.env.GROQ_API_KEY?.trim() || '';
    if (!groqKey || isPlaceholderValue(groqKey)) {
      errors.push('GROQ_API_KEY is required to run the Groq AI agent.');
    }
  }

  const cfg = buildConfig();
  if (cfg.corsOrigins.includes('*')) {
    errors.push('CORS_ORIGINS must not contain "*" when credentials are enabled.');
  }
  if (cfg.clerkAuthorizedParties.includes('*')) {
    errors.push('CLERK_AUTHORIZED_PARTIES must not contain "*".');
  }

  if (errors.length > 0) {
    throw new Error(
      `Invalid server environment configuration:\n- ${errors.join('\n- ')}`,
    );
  }

  return cfg;
}
