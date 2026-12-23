/**
 * Authenticated MCP client wrapping @modelcontextprotocol/sdk StreamableHTTPClientTransport.
 * Dynamically lists the 8 Twiggy MCP tools, converts JSON Schemas to OpenAI tool defs,
 * executes tool calls, redacts bearer tokens in all errors/logs, and supports DI for tests.
 */

import { config } from '../config/env.js';

/**
 * Redact bearer tokens and sensitive credentials from error messages/text.
 * @param {string} text
 * @param {string} [bearerToken]
 * @returns {string}
 */
export function redactBearerToken(text, bearerToken) {
  let out = String(text ?? '');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  if (typeof bearerToken === 'string' && bearerToken.length >= 6) {
    out = out.split(bearerToken).join('[REDACTED]');
  }
  return out;
}

/**
 * Convert an MCP tool definition into an OpenAI Chat Completions function tool definition.
 * @param {{ name: string, description?: string, inputSchema?: Record<string, any> }} tool
 */
export function mcpToolToOpenAiTool(tool) {
  const schema =
    tool?.inputSchema && typeof tool.inputSchema === 'object'
      ? structuredClone(tool.inputSchema)
      : { type: 'object', properties: {} };

  // Strip JSON Schema meta keyword that strict OpenAI-compatible gateways sometimes reject
  delete schema.$schema;
  if (!schema.type) schema.type = 'object';
  if (!schema.properties) schema.properties = {};

  // Some OpenAI-compatible providers (e.g. Groq gpt-oss-120b) emit "" for unused optional
  // string parameters; avoid minLength: 1 on non-required string fields so tool calls validate.
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    if (!requiredSet.has(propName) && propSchema && typeof propSchema === 'object' && propSchema.type === 'string') {
      if (propSchema.minLength === 1) {
        delete propSchema.minLength;
      }
    }
  }

  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: schema,
    },
  };
}

/**
 * Parse MCP callTool response into a uniform object.
 * @param {any} raw
 */
export function parseMcpToolResult(raw) {
  if (!raw || typeof raw !== 'object') {
    return { isError: false, raw, data: raw, text: String(raw ?? '') };
  }

  const isError = Boolean(raw.isError);
  const contentBlocks = Array.isArray(raw.content) ? raw.content : [];
  const textParts = contentBlocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text);
  const text = textParts.join('\n').trim();

  let data = raw.structuredContent ?? null;
  if (!data && text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { text };
    }
  }
  if (!data) {
    data = {};
  }

  return { isError, raw, data, text };
}

/**
 * Connect an authenticated MCP client to the Twiggy Genie /mcp endpoint.
 *
 * @param {{
 *   bearerToken: string,
 *   mcpUrl?: string,
 *   clientName?: string,
 *   clientVersion?: string,
 *   clientFactory?: (opts: { mcpUrl: string, bearerToken: string }) => Promise<{ listTools: Function, callTool: Function, close?: Function }>,
 * }} options
 */
export async function createTwiggyMcpClient(options) {
  const {
    bearerToken,
    mcpUrl = config.publicMcpUrl,
    clientName = 'twiggy-genie-agent',
    clientVersion = '1.0.0',
    clientFactory,
  } = options ?? {};

  if (!bearerToken) {
    throw new Error('Missing bearer token for MCP connection');
  }

  let sdkClient;
  let transport = null;

  try {
    if (typeof clientFactory === 'function') {
      sdkClient = await clientFactory({ mcpUrl, bearerToken });
    } else {
      const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
        import('@modelcontextprotocol/sdk/client/index.js'),
        import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
      ]);

      transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${bearerToken}`,
          },
        },
      });

      sdkClient = new Client({
        name: clientName,
        version: clientVersion,
      });

      await sdkClient.connect(transport);
    }
  } catch (err) {
    const safeMsg = redactBearerToken(err?.message ?? 'MCP connection failed', bearerToken);
    const wrapped = new Error(`Failed to connect to MCP server: ${safeMsg}`);
    wrapped.status = err?.status ?? 502;
    throw wrapped;
  }

  /**
   * List available tools dynamically and return both raw MCP tools and OpenAI definitions.
   */
  async function listTools() {
    try {
      const response = await sdkClient.listTools();
      const mcpTools = Array.isArray(response?.tools) ? response.tools : Array.isArray(response) ? response : [];
      return {
        mcpTools,
        openAiTools: mcpTools.map(mcpToolToOpenAiTool),
      };
    } catch (err) {
      const safeMsg = redactBearerToken(err?.message ?? 'MCP listTools failed', bearerToken);
      const wrapped = new Error(`MCP listTools failed: ${safeMsg}`);
      wrapped.status = err?.status ?? 502;
      throw wrapped;
    }
  }

  /**
   * Execute an MCP tool call with redacted error reporting.
   * @param {string} name
   * @param {Record<string, any>} args
   */
  async function callTool(name, args = {}) {
    try {
      const raw = await sdkClient.callTool({
        name,
        arguments: args && typeof args === 'object' ? args : {},
      });
      return parseMcpToolResult(raw);
    } catch (err) {
      const safeMsg = redactBearerToken(err?.message ?? 'MCP callTool failed', bearerToken);
      return {
        isError: true,
        raw: null,
        data: { error: safeMsg, code: 'MCP_TOOL_ERROR' },
        text: safeMsg,
      };
    }
  }

  /**
   * Cleanly close MCP client and transport.
   */
  async function close() {
    try {
      if (typeof sdkClient?.close === 'function') {
        await sdkClient.close();
      } else if (typeof transport?.close === 'function') {
        await transport.close();
      }
    } catch {
      // Ignore close errors during teardown
    }
  }

  return { listTools, callTool, close };
}
