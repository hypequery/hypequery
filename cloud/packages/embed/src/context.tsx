import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { EmbedClient } from "./client";
import type {
  EmbedCatalog,
  EmbedUsageLimit,
  HostEvent,
  MessageUsage,
  QueryFilter,
} from "./protocol";
import { EmbedRequestError } from "./protocol";
import { themeVariables, type EmbedTheme } from "./theme";
import { AssistantIconContext } from "./ui/assistant-mark";
import { AnswerSourceProvider, type AnswerSource, type ChartRenderer } from "./ui/answer-card";
import { PortalContainerContext } from "./ui/portal";
import { useReportProblem, type SendReport } from "./ui/report-problem";
import { dashboardOfAnswer, withAnswer } from "./ui/dashboard/lib/pin-answer";
import { asCardResult } from "./ui/dashboard/library/use-card-actions";
import { pageFiltersFor } from "./ui/query-edit";
import { TooltipProvider } from "./ui/tooltip";
import { createQueryStore, QueryStoreProvider } from "./ui/query-store";

interface EmbedContextValue {
  readonly client: EmbedClient;
  readonly onEvent: (event: HostEvent) => void;
  readonly locale: string | undefined;
  readonly pageFilters: readonly QueryFilter[];
  /** The end user's messages today; null until known. */
  readonly usage: MessageUsage | null;
  readonly setUsage: (usage: MessageUsage) => void;
  /** The last usage-limit refusal, daily or monthly; the composer waits on it. */
  readonly limitHold: LimitHold | null;
  readonly setLimitHold: (hold: LimitHold | null) => void;
}

/** A usage-limit refusal as the server gave it: which limit, its message, when it's back. */
export type LimitHold = {
  readonly limit?: EmbedUsageLimit;
  readonly message: string;
  readonly resetsAt?: string;
};

const EmbedContext = createContext<EmbedContextValue | null>(null);

export interface EmbedProviderProps {
  readonly client: EmbedClient;
  readonly theme?: EmbedTheme;
  /** Answers, saved dashboards, errors and usage limits, without result rows. */
  readonly onEvent?: (event: HostEvent) => void;
  /** Number and date formatting; defaults to the browser's. */
  readonly locale?: string;
  /**
   * "How it's calculated" on answer cards. Defaults to the permission set's
   * setting; a host may turn it off, not on past the set (the query is the
   * end user's own either way).
   */
  readonly showQuery?: boolean;
  /**
   * Inline answer controls (measures, split, filters, grain, range, sort,
   * export), offering only the fields the end user may query. On by default.
   */
  readonly controls?: boolean;
  /**
   * The host page's filters (decision 0015 §4), e.g. the account being viewed:
   * cards and tiles on datasets that declare them are narrowed and show them
   * as locked chips, and the assistant's queries are narrowed too. Not a
   * security boundary: anything that must hold goes in the token.
   */
  readonly pageFilters?: readonly QueryFilter[];
  /** Draws answer charts with your own library instead of the built-in renderer. */
  readonly Chart?: ChartRenderer;
  readonly className?: string;
  readonly children: ReactNode;
}

const NO_FILTERS: readonly QueryFilter[] = [];

/** Provides the client and theme to everything inside it, and is the theming root. */
export function EmbedProvider({
  client,
  theme,
  onEvent,
  locale,
  showQuery,
  controls = true,
  pageFilters = NO_FILTERS,
  Chart,
  className,
  children,
}: EmbedProviderProps) {
  const [usage, setUsage] = useState<MessageUsage | null>(null);
  const [limitHold, setLimitHold] = useState<LimitHold | null>(null);
  // Today's messages, for the limit notice; each turn and refusal updates it.
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => client.getUsage())
      .then(
        (loaded) => live && setUsage(loaded),
        // Unknown until the first turn says (e.g. an API without /embed/usage).
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [client]);
  // A refusal holds the composer until its limit starts again.
  useEffect(() => {
    if (!limitHold?.resetsAt) return;
    const wait = new Date(limitHold.resetsAt).getTime() - Date.now();
    // Timers can't wait past ~24 days; a monthly cap further out is lifted by a reload.
    const timer = setTimeout(() => setLimitHold(null), Math.min(Math.max(wait, 0), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [limitHold]);
  const value = useMemo(
    () => ({
      client,
      onEvent: onEvent ?? (() => undefined),
      locale,
      pageFilters,
      usage,
      setUsage,
      limitHold,
      setLimitHold,
    }),
    [client, onEvent, locale, pageFilters, usage, limitHold],
  );
  // Popovers and tooltips mount in here, inside the scoped styles and the frame.
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const identityVersion = useIdentityVersion(client);
  const pageFiltersKey = JSON.stringify(pageFilters);
  // What this embed fetched recently. A new person, or new page filters (which
  // narrow every query), get a new store: nothing fetched before carries over,
  // even a query still in flight.
  const store = useMemo(
    () => createQueryStore(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, identityVersion, pageFiltersKey],
  );
  return (
    <EmbedContext.Provider value={value}>
      <div
        ref={setRoot}
        className={["hq-embed", className].filter(Boolean).join(" ")}
        data-scheme={theme?.colorScheme ?? "light"}
        data-density={theme?.density ?? "comfortable"}
        style={themeVariables(theme)}
      >
        <PortalContainerContext.Provider value={root}>
          <QueryStoreProvider store={store}>
            <EmbedAnswers
              {...(showQuery === undefined ? {} : { showQuery })}
              controls={controls}
              {...(Chart ? { Chart } : {})}
            >
              <AssistantIconContext.Provider value={theme?.icon}>
                <TooltipProvider delayDuration={150}>{children}</TooltipProvider>
              </AssistantIconContext.Provider>
            </EmbedAnswers>
          </QueryStoreProvider>
        </PortalContainerContext.Provider>
      </div>
    </EmbedContext.Provider>
  );
}

/**
 * Where answer cards get rows and controls: queries run as the end user
 * through the same client; the catalog says which fields the controls may
 * offer and whether export and "How it's calculated" are allowed.
 */
function EmbedAnswers({
  showQuery,
  controls,
  Chart,
  children,
}: {
  showQuery?: boolean;
  controls: boolean;
  Chart?: ChartRenderer;
  children: ReactNode;
}) {
  const { client, onEvent, pageFilters } = useEmbed();
  const { catalog } = useEmbedCatalog();
  const sendReport = useCallback<SendReport>(
    (answerId, text) => client.reportAnswer(answerId, text),
    [client],
  );
  const { readings, dialog } = useReportProblem(sendReport);
  const source = useMemo<AnswerSource>(() => {
    const datasets = new Map(catalog?.datasets.map((dataset) => [dataset.name, dataset]));
    // The host may hide it; only the permission set decides whether it may show.
    const show =
      showQuery === false || catalog?.permissions.showQuery === false
        ? false
        : (showQuery ?? catalog?.permissions.showQuery);
    return {
      runQuery: (dataset, query, signal) => client.runQuery(dataset, query, signal),
      // Tables page and sort on the server, as the end user, like a dashboard tile.
      runTile: (run, tile, body, signal) =>
        client.runDraftTile(
          tile,
          { ...body, ...(pageFilters.length ? { pageFilters } : {}) },
          signal,
          run.kind === "preview" ? run.display : undefined,
        ),
      ...(show === undefined ? {} : { showQuery: show }),
      ...(Chart ? { Chart } : {}),
      ...(controls && catalog ? { datasetOf: (name: string) => datasets.get(name) } : {}),
      allowExport: catalog?.permissions.allowExport ?? false,
      ...(pageFilters.length && catalog
        ? { pageFilters: (name: string) => pageFiltersFor(datasets.get(name), pageFilters) }
        : {}),
      // Only Report a problem, which sends the person's words to the team's Inbox.
      readings,
      // "Add to dashboard", as in the app's chat: one of theirs, or a new one.
      addToDashboard: {
        listDashboards: () => asCardResult(() => client.listDashboards("mine")),
        pin: (dashboardId, answer) =>
          asCardResult(async () => {
            // From the latest version, so a change made meanwhile isn't lost; a save
            // refused as stale (saved elsewhere in between) is tried once more.
            const save = async () => {
              const latest = await client.getDashboard(dashboardId);
              return client.saveDashboard(
                dashboardId,
                withAnswer(latest.document, answer),
                latest.revision,
              );
            };
            const saved = await save().catch((cause: unknown) => {
              if (cause instanceof EmbedRequestError && cause.status === 409) return save();
              throw cause;
            });
            onEvent({ type: "dashboardSaved", dashboardId: saved.id, revision: saved.revision });
            return saved;
          }),
        pinNew: (answer) =>
          asCardResult(async () => {
            const saved = await client.createDashboard(dashboardOfAnswer(answer));
            onEvent({ type: "dashboardSaved", dashboardId: saved.id, revision: saved.revision });
            return saved;
          }),
      },
    };
  }, [client, onEvent, catalog, showQuery, controls, Chart, pageFilters, readings]);
  return (
    <AnswerSourceProvider source={source}>
      {children}
      {dialog}
    </AnswerSourceProvider>
  );
}

export function useEmbed(): EmbedContextValue {
  const value = useContext(EmbedContext);
  if (!value) throw new Error("Embed hooks and components must be used inside <EmbedProvider>.");
  return value;
}

/** Goes up when the client's token comes to be for someone else. */
function useIdentityVersion(client: EmbedClient) {
  const subscribe = useCallback((notify: () => void) => client.onIdentityChange(notify), [client]);
  const read = () => client.identityVersion;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * One catalog request per client and person: it changes only when the
 * token's permission set does, which a new person may bring.
 */
const catalogs = new WeakMap<
  EmbedClient,
  { readonly identityVersion: number; readonly pending: Promise<EmbedCatalog> }
>();

/**
 * The datasets and fields the end user may query and their permission set's
 * switches, loaded once per client. Answer controls and dashboards read it;
 * null while it loads.
 */
export function useEmbedCatalog() {
  const { client } = useEmbed();
  const identityVersion = useIdentityVersion(client);
  const [state, setState] = useState<{
    readonly client: EmbedClient;
    readonly catalog: EmbedCatalog | null;
    readonly error: string | null;
  } | null>(null);
  useEffect(() => {
    let live = true;
    const known = catalogs.get(client);
    let pending = known?.identityVersion === identityVersion ? known.pending : undefined;
    if (!pending) {
      const loading = client.getCatalog();
      pending = loading;
      catalogs.set(client, { identityVersion, pending: loading });
      // A failure isn't cached: the next mount asks again.
      loading.catch(() => {
        if (catalogs.get(client)?.pending === loading) catalogs.delete(client);
      });
    }
    pending.then(
      (catalog) => live && setState({ client, catalog, error: null }),
      (cause: unknown) =>
        live && setState({ client, catalog: null, error: (cause as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [client, identityVersion]);
  // The previous person's catalog shows until the new one loads: it only
  // shapes the controls, and the server checks every query against the token.
  const current = state?.client === client ? state : null;
  return {
    catalog: current?.catalog ?? null,
    error: current?.error ?? null,
    loading: current === null,
  };
}
