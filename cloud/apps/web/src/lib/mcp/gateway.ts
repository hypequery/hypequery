import { MCP_PACKAGE_VERSION, type MCPToolExecutor } from "@hypequery/mcp";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  PROJECT_MCP_DESCRIPTION,
  serverInfo as describeServer,
  type ServerInfo,
} from "@/lib/endpoints/app-listing";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { MCP_SERVER_INSTRUCTIONS } from "../mcp-catalog/agent-guidance";
import type { McpPrincipalContext } from "./authorization";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  McpHttpError,
  isUndeliverableCancellation,
  parseMcpMessage,
  readBoundedBody,
  rpcError,
  validateMcpHeaders,
} from "./http-boundary";
import {
  MCP_MAX_REQUEST_BYTES,
  MCP_MAX_RESPONSE_BYTES,
  resolveMcpTimeout,
  withMcpDeadline,
} from "../mcp-catalog/request-budget";

export const MCP_GATEWAY_ALLOWED_METHODS = "POST, DELETE, OPTIONS";

export interface McpGatewayRequestContext {
  readonly request: Request;
  readonly signal: AbortSignal;
  /**
   * The authorized caller the route resolved, when there is one.
   *
   * The gateway never inspects it — authorization is the route's job. It is
   * carried so that the catalog this principal may see can be loaded, and so it
   * can be handed to the deployment data plane, without either having to
   * re-derive who is asking.
   */
  readonly principal?: McpPrincipalContext;
}

export interface McpGatewayOptions {
  readonly createExecutor: (
    context: McpGatewayRequestContext,
  ) => MCPToolExecutor | Promise<MCPToolExecutor>;
  readonly name?: string;
  readonly version?: string;
  /**
   * Title, description, website and icons sent on `initialize`. A
   * project endpoint's by default; the app's connector passes its own.
   */
  readonly serverInfo?: ServerInfo;
  /** Sent on `initialize`; the data endpoints' guidance unless a surface has its own. */
  readonly instructions?: string;
  /** Advertise and serve the executor's prompts; only surfaces that have some (the member connector). */
  readonly prompts?: boolean;
  /** May tighten the server's 30-second deadline. Includes body reading and setup. */
  readonly timeoutMs?: number;
  /**
   * A longer deadline for one parsed message, from the exchange's start: an
   * end user's `ask`. Capped at `MCP_ASK_TIMEOUT_MS`.
   */
  readonly deadlineFor?: (message: JSONRPCMessage) => number | undefined;
  /** Passed through to `createExecutor`; the gateway itself never reads it. */
  readonly principal?: McpPrincipalContext;
  /**
   * Inspects the parsed message before an executor is built. Returning a
   * `Response` refuses the request.
   *
   * The gateway parses; it does not interpret. Session policy — who may use
   * which session, and whether the generation they listed is still active — is
   * the route's, and needs the method name the gateway has already decoded.
   * Refusing here means a rejected call never reaches a catalog.
   */
  readonly inspect?: (message: JSONRPCMessage) => Promise<Response | undefined>;
  /**
   * Decorates outgoing headers only after a successful JSON-RPC result.
   *
   * Used to attach `Mcp-Session-Id`, which must only be sent for an exchange
   * that actually succeeded.
   */
  readonly decorate?: (message: JSONRPCMessage, headers: Headers) => Promise<void>;
}

/**
 * The MCP server for one exchange: Core's executor behind the SDK, plus the
 * server `instructions` an agent reads on `initialize`.
 *
 * Built here rather than with Core's `createMCPProtocolServer`, which takes no
 * instructions and always advertises prompts. Prompts are not
 * advertised: the app serves none, and a capability with nothing behind it only
 * invites clients to poll it, so only a surface that serves some (`prompts`)
 * advertises them. The handlers are Core's, one for one.
 */
function createGatewayServer(
  executor: MCPToolExecutor,
  options: Pick<McpGatewayOptions, "name" | "version" | "serverInfo" | "instructions" | "prompts">,
) {
  const { instructions = MCP_SERVER_INSTRUCTIONS, prompts = false } = options;
  const info =
    options.serverInfo ??
    describeServer(oauthIssuer(), {
      name: "hypequery-mcp-server",
      description: PROJECT_MCP_DESCRIPTION,
    });
  const server = new Server(
    {
      ...info,
      name: options.name ?? info.name,
      version: options.version ?? MCP_PACKAGE_VERSION,
    },
    { capabilities: { tools: {}, ...(prompts ? { prompts: {} } : {}) }, instructions },
  );
  if (prompts) {
    server.setRequestHandler(ListPromptsRequestSchema, (_request, extra) =>
      executor.listPrompts(extra.signal),
    );
    server.setRequestHandler(GetPromptRequestSchema, (request, extra) =>
      executor.getPrompt(request.params.name, request.params.arguments, extra.signal),
    );
  }
  server.setRequestHandler(ListToolsRequestSchema, (_request, extra) =>
    executor.listTools(extra.signal),
  );
  server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    executor.callTool(request.params.name, request.params.arguments, extra.signal),
  );
  return server;
}

/** Auth/Origin checks belong to the route; protocol framing belongs to the SDK. */
export async function handleMcpGatewayRequest(
  request: Request,
  options: McpGatewayOptions,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { Allow: MCP_GATEWAY_ALLOWED_METHODS } });
  }
  if (request.method !== "POST") {
    return rpcError(405, -32600, "This endpoint accepts POST.", {
      Allow: MCP_GATEWAY_ALLOWED_METHODS,
    });
  }
  const timeout = resolveMcpTimeout(options.timeoutMs);
  let timedOut = false;
  try {
    validateMcpHeaders(request);
    return await withMcpDeadline(request.signal, timeout, async (signal, extendTo) => {
      const onAbort = () => {
        timedOut = !request.signal.aborted;
      };
      signal.addEventListener("abort", onAbort, { once: true });
      let server: Server | undefined;
      const close = () => {
        void server?.close().catch(() => undefined);
      };
      signal.addEventListener("abort", close, { once: true });
      try {
        signal.throwIfAborted();
        const payload = parseMcpMessage(
          await readBoundedBody(request.body, MCP_MAX_REQUEST_BYTES, signal),
        );
        // Acknowledged without building an executor: there is no other request
        // in this process whose work it could stop.
        if (isUndeliverableCancellation(payload)) {
          return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
        }
        const refusal = await options.inspect?.(payload);
        if (refusal) return refusal;
        const longer = options.deadlineFor?.(payload);
        if (longer !== undefined) extendTo(longer);
        const executor = await options.createExecutor({
          request,
          signal,
          principal: options.principal,
        });
        // A late factory result must never construct a server after timeout.
        signal.throwIfAborted();
        server = createGatewayServer(executor, options);
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        await server.connect(transport);
        signal.throwIfAborted();
        const response = await transport.handleRequest(request, { parsedBody: payload });
        const bytes = await readBoundedBody(response.body, MCP_MAX_RESPONSE_BYTES, signal, 502);
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", "no-store");
        // SDK errors can use HTTP 200. Commit session state only when the
        // response is a result for this request, never for an error/notification.
        if (options.decorate && response.ok && bytes.byteLength > 0) {
          const answered = parseMcpMessage(bytes);
          if ("result" in answered && "id" in payload && answered.id === payload.id) {
            await options.decorate(payload, headers);
          }
        }
        return new Response(response.body === null ? null : bytes, {
          status: response.status,
          headers,
        });
      } finally {
        signal.removeEventListener("abort", close);
        signal.removeEventListener("abort", onAbort);
        await server?.close().catch(() => undefined);
      }
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (timedOut) return rpcError(504, -32603, "The MCP request exceeded its deadline.");
    if (error instanceof McpHttpError) return rpcError(error.status, error.code, error.message);
    // Named fields rather than the error object: a thrown value can carry
    // arbitrary properties, and a request header or credential is exactly the
    // sort of thing that ends up on one. The caller still learns nothing.
    console.error("MCP gateway operation failed.", {
      code: "HQ_CLOUD_MCP_EXCHANGE_FAILED",
      ...(error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : { thrown: typeof error }),
    });
    return rpcError(500, -32603, "The MCP gateway could not answer the request.");
  }
}
