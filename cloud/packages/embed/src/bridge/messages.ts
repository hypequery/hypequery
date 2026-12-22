import type { EmbedToken } from "../token";
import type { HostEvent, QueryFilter } from "../protocol";
import type { EmbedTheme } from "../embed-theme";

/**
 * The postMessage protocol between a host page and the hosted embed iframe
 * (decision 0015 §8). Tokens travel only here, never in URLs or cookies.
 */
export const BRIDGE_VERSION = 2;

/** What the host chooses when it mounts the embed, and may change later. */
export type EmbedFrameOptions = {
  /** `chat` (the workspace, the default) or one `dashboard` on its own. */
  readonly view?: "chat" | "dashboard";
  readonly threadId?: string | null;
  readonly dashboardId?: string | null;
  /** In the dashboard view: offer the chat beside it. */
  readonly chat?: boolean;
  readonly theme?: EmbedTheme;
  readonly pageFilters?: readonly QueryFilter[];
  readonly starterPrompts?: readonly string[];
  readonly greeting?: string;
  readonly title?: string;
  readonly locale?: string;
};

/** A command from the host. */
export type EmbedCommand =
  | { readonly command: "ask"; readonly text: string }
  | { readonly command: "openThread"; readonly threadId: string | null }
  | { readonly command: "openDashboard"; readonly dashboardId: string | null }
  | { readonly command: "setContext"; readonly pageFilters: readonly QueryFilter[] }
  | { readonly command: "setTheme"; readonly theme: EmbedTheme };

type Envelope = { readonly hq: "embed"; readonly v: typeof BRIDGE_VERSION };

/** Frame to host. */
export type FrameMessage = Envelope &
  (
    | { readonly type: "ready" }
    | { readonly type: "getToken"; readonly id: number }
    | { readonly type: "event"; readonly event: HostEvent }
    | { readonly type: "resize"; readonly height: number }
    | { readonly type: "threadChange"; readonly threadId: string | null }
    | { readonly type: "dashboardChange"; readonly dashboardId: string | null }
  );

/** Host to frame. */
export type HostMessage = Envelope &
  (
    | { readonly type: "init"; readonly options: EmbedFrameOptions }
    | {
        readonly type: "token";
        readonly id: number;
        readonly token?: EmbedToken;
        readonly error?: string;
      }
    | ({ readonly type: "command" } & EmbedCommand)
  );

export function envelope<T extends object>(message: T): Envelope & T {
  return { hq: "embed", v: BRIDGE_VERSION, ...message };
}

export function isBridgeMessage(data: unknown): data is { type: string } & Envelope {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as Envelope).hq === "embed" &&
    (data as Envelope).v === BRIDGE_VERSION &&
    typeof (data as { type?: unknown }).type === "string"
  );
}

/**
 * Whether `origin` is one of `allowed`: exact origins, or `https://*.acme.com`
 * for any subdomain of acme.com (not acme.com itself), as the environment's
 * allowed-origins list stores them.
 */
export function originAllowed(origin: string, allowed: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  return allowed.some((pattern) => {
    if (pattern === origin) return true;
    const wildcard = /^(https?):\/\/\*\.([^/:]+)(?::(\d+))?$/.exec(pattern);
    if (!wildcard) return false;
    const [, scheme, domain, port] = wildcard;
    return (
      url.protocol === `${scheme}:` &&
      url.hostname.endsWith(`.${domain}`) &&
      url.port === (port ?? "")
    );
  });
}
