/** @internal Hosted-frame application. Hosts use `@hypequery/embed/iframe`. */
import { useEffect, useMemo, useState } from "react";
import { Dashboard } from "./embed-dashboard";
import { connectToHost, type FrameBridge } from "./bridge/frame";
import { EmbedClient, type EmbedToken } from "./client";
import { EmbedProvider } from "./context";
import type { QueryFilter } from "./protocol";
import type { EmbedTheme } from "./theme";
import { ErrorNotice } from "./ui/error-notice";
import { Skeleton } from "./ui/skeleton";
import { EmbedWorkspace } from "./workspace";

export interface EmbedFrameProps {
  /** The project's allowed origins: the only pages that may frame and talk to this. */
  readonly allowedOrigins: readonly string[];
  /** The project's customer API domain, e.g. `https://acme-analytics.hypequery.app`. */
  readonly apiOrigin: string;
  /** Makes the client instead, e.g. a stand-in for a preview. Tokens still come over the bridge. */
  readonly createClient?: (getToken: () => Promise<EmbedToken>) => EmbedClient;
}

/**
 * The hosted embed page's app: the same React SDK, driven over the
 * postMessage bridge instead of props. Tokens come from the host page's
 * `getToken`, through the bridge; events, thread and dashboard changes and
 * the content's height go back to it; `ask`, `openThread`, `openDashboard`,
 * `setContext` and `setTheme` come in as commands.
 */
export function EmbedFrame({ allowedOrigins, apiOrigin, createClient }: EmbedFrameProps) {
  const [state, setState] = useState<
    { readonly bridge: FrameBridge } | { readonly error: string } | null
  >(null);
  useEffect(() => {
    let bridge: FrameBridge | null = null;
    let live = true;
    connectToHost({ allowedOrigins }).then(
      (connected) => {
        // Unmounted before the host answered: nothing is left listening.
        if (!live) return connected.close();
        bridge = connected;
        setState({ bridge: connected });
      },
      (cause: unknown) =>
        live &&
        setState({ error: cause instanceof Error ? cause.message : "The embed couldn't start." }),
    );
    return () => {
      live = false;
      bridge?.close();
    };
  }, [allowedOrigins]);

  if (state && "error" in state)
    return (
      <div className="hq-embed" style={{ padding: 24 }}>
        <ErrorNotice message={state.error} />
      </div>
    );
  if (!state)
    return (
      <div className="hq-embed" role="status" aria-label="Loading" style={{ padding: 16 }}>
        <Skeleton className="h-6 w-40" />
      </div>
    );
  return (
    <FramedEmbed
      bridge={state.bridge}
      apiOrigin={apiOrigin}
      {...(createClient ? { createClient } : {})}
    />
  );
}

function FramedEmbed({
  bridge,
  apiOrigin,
  createClient,
}: {
  bridge: FrameBridge;
  apiOrigin: string;
  createClient?: EmbedFrameProps["createClient"];
}) {
  const { options } = bridge;
  const client = useMemo(() => {
    const getToken = () => bridge.getToken();
    return createClient
      ? createClient(getToken)
      : new EmbedClient({ baseUrl: apiOrigin, getToken });
    // A new client per bridge; a host's createClient is fixed for the frame's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiOrigin, bridge]);
  const [theme, setTheme] = useState<EmbedTheme | undefined>(options.theme);
  const [pageFilters, setPageFilters] = useState<readonly QueryFilter[]>(options.pageFilters ?? []);
  const [threadId, setThreadId] = useState<string | null>(options.threadId ?? null);
  const [dashboardId, setDashboardId] = useState<string | null>(options.dashboardId ?? null);
  const [ask, setAsk] = useState<{ id: number; text: string } | undefined>();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);

  useEffect(
    () =>
      bridge.onCommand((command) => {
        if (command.command === "ask")
          setAsk((current) => ({ id: (current?.id ?? 0) + 1, text: command.text }));
        else if (command.command === "openThread") setThreadId(command.threadId);
        else if (command.command === "openDashboard") setDashboardId(command.dashboardId);
        else if (command.command === "setContext") setPageFilters(command.pageFilters);
        else if (command.command === "setTheme") setTheme(command.theme);
      }),
    [bridge],
  );

  // The content's height, for a host that grows the iframe to fit.
  useEffect(() => {
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => bridge.resize(root.scrollHeight));
    observer.observe(root);
    return () => observer.disconnect();
  }, [root, bridge]);

  const dashboardOnly = options.view === "dashboard" && options.chat !== true;
  return (
    <EmbedProvider
      client={client}
      {...(theme ? { theme } : {})}
      onEvent={bridge.emit}
      pageFilters={pageFilters}
      {...(options.locale ? { locale: options.locale } : {})}
    >
      <div ref={setRoot} className={dashboardOnly ? undefined : "flex h-full min-h-0 flex-1"}>
        {dashboardOnly ? (
          dashboardId ? (
            <Dashboard
              id={dashboardId}
              onDuplicate={(id) => {
                setDashboardId(id);
                bridge.dashboardChanged(id);
              }}
            />
          ) : (
            <p className="p-6 text-base text-muted-foreground">No dashboard to show.</p>
          )
        ) : (
          <EmbedWorkspace
            threadId={threadId}
            onThreadChange={(id) => {
              setThreadId(id);
              bridge.threadChanged(id);
            }}
            dashboardId={dashboardId}
            onDashboardChange={(id) => {
              setDashboardId(id);
              bridge.dashboardChanged(id);
            }}
            {...(ask ? { ask } : {})}
            {...(options.starterPrompts ? { starterPrompts: options.starterPrompts } : {})}
            {...(options.greeting ? { greeting: options.greeting } : {})}
            {...(options.title ? { title: options.title } : {})}
          />
        )}
      </div>
    </EmbedProvider>
  );
}
