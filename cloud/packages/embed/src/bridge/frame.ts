import type { EmbedToken } from "../token";
import type { HostEvent } from "../protocol";
import {
  envelope,
  isBridgeMessage,
  originAllowed,
  type EmbedCommand,
  type EmbedFrameOptions,
  type FrameMessage,
  type HostMessage,
} from "./messages";

/** How long the frame waits for the host to answer a token request. */
const TOKEN_TIMEOUT_MS = 15_000;
/** Commands kept for a frame that isn't listening yet; more are dropped. */
const MAX_EARLY_COMMANDS = 50;

/** A host command, checked field by field: the host is trusted to frame us, not to be well-formed. */
function commandOf(message: Extract<HostMessage, { type: "command" }>): EmbedCommand | null {
  const id = (value: unknown) => (typeof value === "string" || value === null ? value : undefined);
  switch (message.command) {
    case "ask":
      return typeof message.text === "string" && message.text.trim()
        ? { command: "ask", text: message.text.slice(0, 4_000) }
        : null;
    case "openThread": {
      const threadId = id(message.threadId);
      return threadId === undefined ? null : { command: "openThread", threadId };
    }
    case "openDashboard": {
      const dashboardId = id(message.dashboardId);
      return dashboardId === undefined ? null : { command: "openDashboard", dashboardId };
    }
    case "setContext":
      return Array.isArray(message.pageFilters)
        ? { command: "setContext", pageFilters: message.pageFilters.slice(0, 10) }
        : null;
    case "setTheme":
      return message.theme && typeof message.theme === "object"
        ? { command: "setTheme", theme: message.theme }
        : null;
    default:
      return null;
  }
}

export class EmbedBridgeError extends Error {
  override name = "EmbedBridgeError";
}

export interface FrameBridge {
  /** The host's origin, once it has answered `ready`. */
  readonly hostOrigin: string;
  /** What the host mounted the embed with. */
  readonly options: EmbedFrameOptions;
  /** Asks the host for a fresh end-user token (it calls its own `getToken`). */
  getToken(): Promise<EmbedToken>;
  /** Host events. */
  emit(event: HostEvent): void;
  resize(height: number): void;
  threadChanged(threadId: string | null): void;
  dashboardChanged(dashboardId: string | null): void;
  onCommand(listener: (command: EmbedCommand) => void): () => void;
  close(): void;
}

/**
 * Connects the hosted embed to the page framing it. Refuses to run
 * at the top level, takes messages only from `window.parent` and only from
 * an allowed origin, and after the handshake talks to that one origin only.
 *
 * The handshake: the frame posts `ready` to each allowed origin it can name
 * (postMessage delivers it only to the one that matches the parent), plus
 * the referrer's origin, or the parent's own where the browser names it
 * (`location.ancestorOrigins`), when it matches a wildcard entry; the host answers
 * `init` with its options, which fixes the host origin.
 */
export function connectToHost({
  allowedOrigins,
  window: frame = globalThis.window,
  timeoutMs = 10_000,
}: {
  readonly allowedOrigins: readonly string[];
  readonly window?: Window;
  /** How long to wait for the host's `init`. */
  readonly timeoutMs?: number;
}): Promise<FrameBridge> {
  if (!frame || frame.parent === frame)
    return Promise.reject(
      new EmbedBridgeError("This page only runs inside an embed on an allowed site."),
    );
  const parent = frame.parent;
  const candidates = new Set(allowedOrigins.filter((origin) => !origin.includes("*")));
  try {
    const referrer = new URL(frame.document.referrer).origin;
    if (originAllowed(referrer, allowedOrigins)) candidates.add(referrer);
  } catch {
    // No referrer (or a stripped one): exact entries still reach the host.
  }
  // Where the browser names the parent's origin (Chromium, Safari), a wildcard
  // entry is matched without the referrer, which a host's policy may withhold.
  const ancestor = frame.location?.ancestorOrigins?.[0];
  if (ancestor && originAllowed(ancestor, allowedOrigins)) candidates.add(ancestor);
  if (candidates.size === 0)
    return Promise.reject(new EmbedBridgeError("No site is allowed to embed this."));

  return new Promise((resolve, reject) => {
    let hostOrigin: string | null = null;
    let nextId = 1;
    const pending = new Map<
      number,
      { resolve: (token: EmbedToken) => void; reject: (error: Error) => void }
    >();
    const listeners = new Set<(command: EmbedCommand) => void>();
    // Commands that arrive before anything listens, e.g. `embed.ask(...)` sent
    // straight after `mountEmbed`, wait here and replay in order on subscribe.
    const early: EmbedCommand[] = [];
    const post = (message: FrameMessage) => {
      if (hostOrigin) parent.postMessage(message, hostOrigin);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== parent || !isBridgeMessage(event.data)) return;
      if (hostOrigin ? event.origin !== hostOrigin : !originAllowed(event.origin, allowedOrigins))
        return;
      const message = event.data as HostMessage;
      if (message.type === "init" && !hostOrigin) {
        hostOrigin = event.origin;
        clearTimeout(timer);
        resolve(bridge(hostOrigin, message.options ?? {}));
      } else if (message.type === "token") {
        const waiting = pending.get(message.id);
        if (!waiting) return;
        pending.delete(message.id);
        if (message.token) waiting.resolve(message.token);
        else waiting.reject(new EmbedBridgeError(message.error ?? "The host has no token."));
      } else if (message.type === "command") {
        const command = commandOf(message);
        if (!command) return;
        if (listeners.size === 0) {
          if (early.length < MAX_EARLY_COMMANDS) early.push(command);
        } else for (const listener of listeners) listener(command);
      }
    };
    frame.addEventListener("message", onMessage);
    const timer = setTimeout(() => {
      frame.removeEventListener("message", onMessage);
      reject(new EmbedBridgeError("The page embedding this didn't answer."));
    }, timeoutMs);
    for (const origin of candidates) {
      parent.postMessage(envelope({ type: "ready" }), origin);
    }

    const bridge = (origin: string, options: EmbedFrameOptions): FrameBridge => ({
      hostOrigin: origin,
      options,
      getToken: () =>
        new Promise<EmbedToken>((resolveToken, rejectToken) => {
          const id = nextId++;
          const timeout = setTimeout(() => {
            pending.delete(id);
            rejectToken(new EmbedBridgeError("The host didn't provide a token in time."));
          }, TOKEN_TIMEOUT_MS);
          pending.set(id, {
            resolve: (token) => {
              clearTimeout(timeout);
              resolveToken(token);
            },
            reject: (error) => {
              clearTimeout(timeout);
              rejectToken(error);
            },
          });
          post(envelope({ type: "getToken", id }));
        }),
      emit: (event) => post(envelope({ type: "event", event })),
      resize: (height) => post(envelope({ type: "resize", height: Math.ceil(height) })),
      threadChanged: (threadId) => post(envelope({ type: "threadChange", threadId })),
      dashboardChanged: (dashboardId) => post(envelope({ type: "dashboardChange", dashboardId })),
      onCommand: (listener) => {
        listeners.add(listener);
        for (const command of early.splice(0)) listener(command);
        return () => listeners.delete(listener);
      },
      close: () => {
        frame.removeEventListener("message", onMessage);
        for (const waiting of pending.values())
          waiting.reject(new EmbedBridgeError("The embed closed."));
        pending.clear();
        listeners.clear();
        early.length = 0;
      },
    });
  });
}
