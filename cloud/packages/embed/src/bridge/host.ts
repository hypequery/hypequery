import type { HostEvent, QueryFilter } from "../protocol";
import type { EmbedTheme } from "../embed-theme";
import type { EmbedToken } from "../token";
import {
  envelope,
  isBridgeMessage,
  type EmbedCommand,
  type EmbedFrameOptions,
  type FrameMessage,
  type HostMessage,
} from "./messages";

// The public API (`@hypequery/embed` and `@hypequery/embed/iframe`). Keep this
// module's runtime imports to `./messages` and `../protocol`, so it bundles
// on its own (e.g. as a `<script>`) without React.
export { EMBED_PROTOCOL_VERSION } from "../protocol";
export type {
  Answer,
  EmbedUsageLimit,
  FilterOperator,
  HostEvent,
  QueryFilter,
  QueryLiteral,
} from "../protocol";
export type { EmbedIcon, EmbedTheme } from "../embed-theme";
export type { EmbedToken } from "../token";
export { BRIDGE_VERSION } from "./messages";
export type { EmbedCommand, EmbedFrameOptions } from "./messages";

export interface MountEmbedOptions extends EmbedFrameOptions {
  /** Where the iframe goes. */
  readonly container: HTMLElement;
  /** The project's hosted embed, e.g. `https://app.hypequery.com/embed/acme-analytics`. */
  readonly url: string;
  /**
   * Returns a fresh end-user token: your backend mints one (or returns your
   * identity provider's JWT). The iframe asks for it through this page; it is
   * never put in a URL or a cookie.
   */
  readonly getToken: () => Promise<EmbedToken>;
  /** Host events: answers, saved dashboards, errors and usage limits, never rows. */
  readonly onEvent?: (event: HostEvent) => void;
  readonly onThreadChange?: (threadId: string | null) => void;
  readonly onDashboardChange?: (dashboardId: string | null) => void;
  /**
   * Grow the iframe to its content (e.g. a dashboard on a page that scrolls).
   * Off by default: a chat fills the height its container gives it.
   */
  readonly autoResize?: boolean;
  /** The iframe's accessible name. */
  readonly title?: string;
}

export interface MountedEmbed {
  readonly iframe: HTMLIFrameElement;
  ask(text: string): void;
  openThread(threadId: string | null): void;
  openDashboard(dashboardId: string | null): void;
  /** The page's filters (decision 0015 §4); they narrow, and show as locked chips. */
  setContext(pageFilters: readonly QueryFilter[]): void;
  setTheme(theme: EmbedTheme): void;
  destroy(): void;
}

/**
 * Mounts the hosted embed in an iframe and bridges the host protocol to it
 * (decision 0015 §8): the ready handshake, token requests answered
 * by `getToken`, events, auto-resize, and the `ask`, `openThread`,
 * `openDashboard` and `setContext` commands. Messages are accepted only from
 * that iframe's window and the embed's origin. No framework needed:
 *
 * ```js
 * const embed = mountEmbed({ container, url, getToken: () => fetch("/token").then((r) => r.json()) });
 * embed.ask("How are we trending?");
 * ```
 */
export function mountEmbed({
  container,
  url,
  getToken,
  onEvent,
  onThreadChange,
  onDashboardChange,
  autoResize = false,
  title = "Analytics assistant",
  ...options
}: MountEmbedOptions): MountedEmbed {
  const origin = new URL(url, globalThis.location?.href).origin;
  const iframe = document.createElement("iframe");
  iframe.src = url;
  iframe.title = title;
  iframe.setAttribute("allow", "clipboard-write");
  iframe.style.border = "0";
  iframe.style.width = "100%";
  iframe.style.height = autoResize ? "480px" : "100%";
  iframe.style.display = "block";
  container.appendChild(iframe);

  let ready = false;
  const queued: HostMessage[] = [];
  const post = (message: HostMessage) => {
    if (!ready) return void queued.push(message);
    iframe.contentWindow?.postMessage(message, origin);
  };
  // What the frame should show now: a frame that reloads asks again, and gets
  // this, not the options it was first mounted with.
  let current: EmbedFrameOptions = options;
  const command = (value: EmbedCommand) => {
    if (value.command === "openThread") current = { ...current, threadId: value.threadId };
    else if (value.command === "openDashboard")
      current = { ...current, dashboardId: value.dashboardId };
    else if (value.command === "setContext")
      current = { ...current, pageFilters: value.pageFilters };
    else if (value.command === "setTheme") current = { ...current, theme: value.theme };
    post(envelope({ type: "command", ...value }));
  };

  const onMessage = async (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow || event.origin !== origin) return;
    if (!isBridgeMessage(event.data)) return;
    const message = event.data as FrameMessage;
    switch (message.type) {
      case "ready": {
        // A reload of the frame asks again; it gets the options as they are now.
        iframe.contentWindow?.postMessage(envelope({ type: "init", options: current }), origin);
        ready = true;
        for (const waiting of queued.splice(0)) iframe.contentWindow?.postMessage(waiting, origin);
        break;
      }
      case "getToken": {
        try {
          const token = await getToken();
          iframe.contentWindow?.postMessage(
            envelope({ type: "token", id: message.id, token }),
            origin,
          );
        } catch (cause) {
          iframe.contentWindow?.postMessage(
            envelope({
              type: "token",
              id: message.id,
              error: cause instanceof Error ? cause.message : "No token.",
            }),
            origin,
          );
        }
        break;
      }
      case "event":
        onEvent?.(message.event);
        break;
      case "resize":
        if (autoResize && Number.isFinite(message.height))
          iframe.style.height = `${Math.max(120, Math.min(message.height, 10_000))}px`;
        break;
      case "threadChange":
        current = { ...current, threadId: message.threadId };
        onThreadChange?.(message.threadId);
        break;
      case "dashboardChange":
        current = { ...current, dashboardId: message.dashboardId };
        onDashboardChange?.(message.dashboardId);
        break;
    }
  };
  window.addEventListener("message", onMessage);

  return {
    iframe,
    ask: (text) => command({ command: "ask", text }),
    openThread: (threadId) => command({ command: "openThread", threadId }),
    openDashboard: (dashboardId) => command({ command: "openDashboard", dashboardId }),
    setContext: (pageFilters) => command({ command: "setContext", pageFilters }),
    setTheme: (theme) => command({ command: "setTheme", theme }),
    destroy: () => {
      window.removeEventListener("message", onMessage);
      iframe.remove();
    },
  };
}
