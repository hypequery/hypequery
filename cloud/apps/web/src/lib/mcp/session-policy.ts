import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { McpPrincipalContext } from "./authorization";
import { MCP_STALE_CONTRACT_CODE } from "../mcp-catalog/discovery";
import { rpcError } from "./http-boundary";
import {
  openMcpSession,
  readMcpSession,
  recordListedGeneration,
  type McpSession,
} from "./sessions";

export const MCP_SESSION_HEADER = "mcp-session-id";

function methodOf(message: JSONRPCMessage): string | undefined {
  return "method" in message ? message.method : undefined;
}

/**
 * Session handling for a gateway that cannot keep one in memory.
 *
 * The SDK's stateful mode assumes the transport instance that answered
 * `initialize` also answers everything after it — `validateSession` refuses
 * otherwise, and a fresh transport per request is exactly what a multi-instance
 * deployment has. Rather than fight that, the transport stays stateless and the
 * session lives in Postgres, which is where it has to live anyway to survive an
 * instance being recycled.
 *
 * What that buys is the thing decision 0002 asks for: the *server* remembers
 * which generation it handed this client, so any spec-compliant MCP client is
 * pinned without being asked to echo a revision back. No custom header, no
 * client cooperation.
 */
export interface McpSessionPolicy {
  inspect(message: JSONRPCMessage): Promise<Response | undefined>;
  decorate(message: JSONRPCMessage, headers: Headers): Promise<void>;
}

export interface McpSessionPolicyOptions {
  readonly request: Request;
  readonly principal: McpPrincipalContext;
  /** The generation currently active, or undefined when nothing is deployed. */
  readonly activationRevision: string | undefined;
}

/**
 * A session the client presented but may not use.
 *
 * Answered as 404 per the MCP spec's session semantics, and identically for an
 * unknown id, an expired one, and one belonging to another caller. A client
 * that sees this opens a new session; an attacker learns nothing about which
 * ids exist.
 */
function sessionNotFound(): Response {
  return rpcError(404, -32001, "The MCP session is not known to this endpoint.");
}

export function createMcpSessionPolicy(options: McpSessionPolicyOptions): McpSessionPolicy {
  let current: McpSession | undefined;

  return {
    async inspect(message) {
      const method = methodOf(message);
      const presented = options.request.headers.get(MCP_SESSION_HEADER);

      if (method === "initialize") {
        // A client re-initializing gets a new session rather than an error: it
        // has evidently lost whatever it had, and refusing would stall it.
        return undefined;
      }

      // A notification carries no id to answer, so refusing one accomplishes
      // nothing a client can act on. `notifications/initialized` in particular
      // arrives before some clients have adopted the session header.
      if (method?.startsWith("notifications/")) return undefined;

      if (!presented) {
        return rpcError(400, -32000, "This endpoint requires an Mcp-Session-Id header.");
      }
      const lookup = await readMcpSession(presented, options.principal);
      if (!lookup.ok) return sessionNotFound();
      current = lookup.session;

      // The check decision 0002 exists for. A call arriving against a
      // generation other than the one this client listed was built from
      // schemas that no longer describe the deployment.
      if (
        method === "tools/call" &&
        current.listedActivationRevision !== null &&
        current.listedActivationRevision !== options.activationRevision
      ) {
        return rpcError(
          409,
          MCP_STALE_CONTRACT_CODE,
          "The tool list this session was given is no longer current. List tools again.",
        );
      }
      return undefined;
    },

    async decorate(message, headers) {
      if (methodOf(message) === "initialize") {
        const opened = await openMcpSession(options.principal);
        headers.set(MCP_SESSION_HEADER, opened.id);
      }

      // Written only after the manifest was actually produced, so a listing
      // that failed cannot leave a client pinned to a generation it never saw.
      if (methodOf(message) === "tools/list" && current && options.activationRevision) {
        await recordListedGeneration(current.id, options.activationRevision);
      }
    },
  };
}
