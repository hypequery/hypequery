"use client";
import { useState, type ReactNode } from "react";
import {
  RiArrowGoBackLine as Reset,
  RiDownload2Line as Download,
  RiEqualizerLine as Adjust,
  RiFlagLine as Flag,
  RiRouteLine as Explain,
  RiThumbDownLine as ThumbDown,
  RiThumbUpLine as ThumbUp,
} from "@remixicon/react";
import type { Answer, ChartSpec, ChartType, DatasetQuery, QueryFilter, Row } from "../protocol";
import { CHART_KINDS, chartAsType, viewsFor } from "../charts";
import { ActionMenuSeparator } from "./action-menu";
import { AnswerControls } from "./answer-controls";
import { AnswerMenu, AnswerMenuChoices, AnswerMenuItem, AnswerMenuPopover } from "./answer-menu";
import {
  useAnswerData,
  useAnswerSource,
  useDatasetNote,
  type ChartRenderer,
} from "./answer-source";
import { Button } from "./button";
import {
  AnswerChart,
  AnswerTable,
  CHART_HEIGHT,
  CHART_TYPE_META,
  ChartSkeleton,
  ExportOptions,
} from "./charts";
import { describeQuery } from "./describe-query";
import { chartFor, withFilters, withoutFilters } from "./query-edit";
import { QueryError } from "./query-error";
import { ErrorNotice } from "./error-notice";
import { ResultFrame, useKeptResult } from "./result-frame";
import { useNearViewport } from "./use-near-viewport";
import { TileData } from "./dashboard/tile-body";
import { AddToDashboardMenu } from "./dashboard/library/add-to-dashboard";
import { tileFromAnswer } from "./dashboard/lib/edits";
import { firstRowsNote } from "./dashboard/lib/transforms";
import { cn } from "./utils";

// Where cards get their rows, and when they load them; kept importable from here.
export {
  AnswerSourceProvider,
  useAnswerData,
  useAnswerSource,
  useDatasetNote,
  type AnswerQueryError,
  type AnswerRows,
  type AnswerSource,
  type ChartRenderer,
} from "./answer-source";
export { useNearViewport } from "./use-near-viewport";

const NONE: readonly QueryFilter[] = [];

/** A toggle in the card (thumbs, Adjust, Explain): a background while it's on, not just its icon. */
const TOGGLE =
  "h-7 px-1.5 text-muted-foreground [&_svg]:size-3.5 aria-pressed:bg-accent-soft aria-pressed:text-foreground";

/** Adjust, beside the thumbs and Explain; the card's other actions are in the header's menu. */
function AnswerActions({
  canAdjust,
  adjusting,
  onAdjust,
}: {
  canAdjust: boolean;
  adjusting: boolean;
  onAdjust: () => void;
}) {
  if (!canAdjust) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={adjusting}
      aria-label="Adjust"
      className={TOGGLE}
      onClick={onAdjust}
    >
      <Adjust aria-hidden />
    </Button>
  );
}

/**
 * An answer: a titled card that runs its own query and draws the result,
 * with a table view and "How it's calculated" one click away. The
 * assistant's reply never states the numbers, so what the card shows is what
 * the data says now. With the dataset's fields (`AnswerSource.datasetOf`),
 * "Adjust" opens inline controls: each edit re-runs the query in place, never
 * through the model, and the card can go back to the original.
 */
export function AnswerCard({
  answer: original,
  Chart,
  showQuery,
  editable = true,
  actions,
  exportable = true,
  className,
}: {
  readonly answer: Answer;
  /** Off when something else explains the answer, e.g. the turn's query step. */
  readonly showQuery?: boolean;
  /** Draws the chart; falls back to the AnswerSource's, then the built-in renderer. */
  readonly Chart?: ChartRenderer;
  /** Off for a card that is part of something else, e.g. a dashboard tile: no Adjust, no Add to dashboard. */
  readonly editable?: boolean;
  /**
   * Host actions in the header, e.g. the app's "Add to dashboard"; none by
   * default. As a function, they get the answer as shown and can replace it.
   */
  readonly actions?: ReactNode | ((answer: Answer, replace: (next: Answer) => void) => ReactNode);
  /**
   * Offer CSV, XLSX and PNG downloads of what the card shows; on by default,
   * and only where the source allows export (an embed's permission set).
   */
  readonly exportable?: boolean;
  readonly className?: string;
}) {
  // What the card shows: the answer, or what the host replaced it with (e.g. edited).
  const [replaced, setReplaced] = useState<{ readonly of: Answer; readonly answer: Answer } | null>(
    null,
  );
  const answer = replaced?.of === original ? replaced.answer : original;
  const source = useAnswerSource();
  const datasetNote = useDatasetNote(answer.dataset);
  const [card, setCard] = useState<HTMLElement | null>(null);
  const visible = useNearViewport(card);
  const dataset = editable ? source.datasetOf?.(answer.dataset) : undefined;
  // The person's own edit of the query, kept without the page's filters.
  const [edit, setEdit] = useState<{ readonly of: Answer; readonly query: DatasetQuery } | null>(
    null,
  );
  const edited = edit?.of === answer ? edit.query : null;
  const [adjusting, setAdjusting] = useState(false);
  // What the last action said: "saving" while one runs, then a note or an error.
  const [saved, setSaved] = useState<"saving" | { ok: boolean; text: string } | null>(null);
  const fail = (cause: unknown, fallback: string) =>
    setSaved({ ok: false, text: cause instanceof Error ? cause.message : fallback });
  const page = source.pageFilters?.(answer.dataset) ?? NONE;
  // The page's filters narrow whatever the card shows; edits are kept without them.
  const query = withFilters(edited ?? answer.query, page);
  const [chosen, setChosen] = useState<{ readonly of: Answer; readonly view: ChartType } | null>(
    null,
  );
  const picked = chosen?.of === answer ? chosen.view : null;
  // An edited query gets its chart from the same rules the assistant's did.
  const chart = edited && dataset ? chartFor(query, dataset, picked ?? undefined) : answer.chart;
  const views = viewsFor(query, chart.type);
  const view = picked && views.includes(picked) ? picked : chart.type;
  // A table runs on the server like a dashboard's where the host can: paged and sorted there.
  const serverTable = Boolean(source.runTile) && view === "table";
  const [tableRows, setTableRows] = useState<readonly Row[] | null>(null);
  // Whether the server table is running: its rows are null after a failed run too.
  const [tableLoading, setTableLoading] = useState(false);
  const {
    rows: cardRows,
    error,
    errorCode,
    requestId,
    loading,
    retry,
    page: resultPage,
    transformedFrom,
  } = useAnswerData({ dataset: answer.dataset, query }, { enabled: visible && !serverTable });
  const setView = (next: ChartType) => setChosen({ of: answer, view: next });
  const shownChart: ChartSpec = view === chart.type ? chart : chartAsType(chart, query, view);
  // What the card draws: this query's result, or, while an edit reruns or after it
  // failed, the last one, dimmed in place until the new one replaces it in one swap.
  const drawn = useKeptResult(
    !serverTable && cardRows
      ? {
          rows: cardRows,
          table: view === "table",
          spec: view === "table" ? chart : shownChart,
          transformedFrom,
          hasMore: Boolean(resultPage?.hasMore),
        }
      : null,
    (result) => [result.rows, result.table, JSON.stringify(result.spec), result.transformedFrom],
  );
  // The server table's rows, kept while it pages, so its menus don't blink.
  const keptTableRows = useKeptResult(serverTable ? tableRows : null, (result) => [result]);
  const busy = serverTable ? tableLoading : loading;
  // What the card's menus see: the rows drawn (disabled while new ones load).
  const rows = serverTable ? keptTableRows : (drawn?.rows ?? null);
  // Rows kept from an earlier query, while this one reruns or after it failed: never
  // downloaded as this query's.
  const stale = serverTable ? keptTableRows !== tableRows : drawn?.rows !== cardRows;
  // The card as shown, with the page's filters (what a host action or a download sees).
  const shown: Answer = { ...answer, query, chart: shownChart };
  // What Add to dashboard keeps: the card as shown, without the page's filters (dashboards are live).
  const kept: Answer = { ...shown, query: withoutFilters(query, page) };
  const hostActions =
    typeof actions === "function"
      ? actions(shown, (next) => setReplaced({ of: original, answer: next }))
      : actions;
  const grain = query.by;
  // Thumbs and Explain (the host's explanation pane); the embed has none and keeps its footer.
  const readings = editable ? source.readings : undefined;
  const [rated, setRated] = useState<"up" | "down" | null>(null);
  const rate = (rating: "up" | "down") => {
    if (!readings?.rate) return;
    setRated(rating);
    readings.rate(original.answerId, rating).then(
      (text) =>
        rating === "up" ? setSaved(null) : setSaved({ ok: true, text: text || "Thanks, noted." }),
      (cause: unknown) => fail(cause, "Could not record that."),
    );
  };
  const ChartView = Chart ?? source.Chart ?? AnswerChart;
  const picker = views.length > 1 && Boolean(rows?.length);
  const canExport = exportable && source.allowExport !== false;
  const downloadable = Boolean(rows?.length) && canExport;
  // Off while new rows load: what would download isn't what's drawn.
  const exportOff = busy || stale;
  // The download formats, opened from the menu; a rerun closes them for good.
  const [downloading, setDownloading] = useState(false);
  if (downloading && exportOff) setDownloading(false);
  // The team's reply, when the member sent this answer to them.
  const reply = readings?.replyOf?.(original.answerId);
  const hasFooterActions = Boolean(
    readings?.rate ||
    readings?.openTrace ||
    readings?.report ||
    dataset ||
    edited ||
    (editable && source.addToDashboard),
  );
  // The card's own actions join the header's one "More actions" menu:
  // a second ⋯ in the footer was one menu too many.
  const add = editable ? source.addToDashboard : undefined;
  const reset =
    edited !== null
      ? () => {
          setEdit(null);
          setChosen(null);
        }
      : null;
  const report = readings?.report ? () => readings.report!(original.answerId) : null;
  const ownActions = Boolean(add || reset || report);
  return (
    <section
      ref={setCard}
      data-slot="answer-card"
      // The request behind the numbers shown, for a host to report.
      data-request-id={requestId}
      aria-label={`Answer: ${answer.title}`}
      aria-busy={busy || undefined}
      className={cn("hq-rise overflow-hidden", className)}
    >
      <header className="flex flex-wrap items-center gap-2 pb-2">
        <h3 className="min-w-0 text-base font-semibold text-balance">{answer.title}</h3>
        {edited || answer.edited ? (
          <span className="text-base text-muted-foreground">· Edited</span>
        ) : null}
        {/* One "More actions" menu: the host's (edit, add to dashboard), download, then the view. */}
        {hostActions || picker || downloadable || ownActions ? (
          <span className="ml-auto flex items-center gap-0.5">
            <AnswerMenu
              items={
                <>
                  {downloadable ? (
                    <AnswerMenuItem
                      icon={<Download aria-hidden />}
                      disabled={exportOff}
                      hint={exportOff ? "Available once the chart updates" : undefined}
                      onSelect={() => setDownloading(true)}
                    >
                      Download
                    </AnswerMenuItem>
                  ) : null}
                  {reset ? (
                    <AnswerMenuItem icon={<Reset aria-hidden />} onSelect={reset}>
                      Back to the original
                    </AnswerMenuItem>
                  ) : null}
                  {report ? (
                    <AnswerMenuItem icon={<Flag aria-hidden />} onSelect={report}>
                      Report a problem
                    </AnswerMenuItem>
                  ) : null}
                  {picker ? (
                    <>
                      {hostActions || downloadable || ownActions ? <ActionMenuSeparator /> : null}
                      <AnswerMenuChoices
                        label="Show as"
                        options={views.map((option) => {
                          const { label, icon: Icon } = CHART_TYPE_META[option];
                          return { value: option, label, icon: <Icon aria-hidden /> };
                        })}
                        value={view}
                        onSelect={setView}
                      />
                    </>
                  ) : null}
                </>
              }
            >
              {hostActions || add ? (
                <span data-slot="answer-actions" className="flex items-center gap-1">
                  {hostActions}
                  {/* Beside the button, like a host's, so its picker stays open once the menu closes. */}
                  {add ? (
                    <AddToDashboardMenu
                      listDashboards={add.listDashboards}
                      pin={(dashboardId) => add.pin(dashboardId, kept)}
                      pinNew={() => add.pinNew(kept)}
                      {...(add.onOpen ? { onOpen: add.onOpen } : {})}
                    />
                  ) : null}
                </span>
              ) : null}
              {downloadable && rows ? (
                <AnswerMenuPopover
                  open={downloading && !exportOff}
                  onOpenChange={setDownloading}
                  className="w-44 p-1"
                >
                  <ExportOptions
                    title={answer.title}
                    rows={rows}
                    labels={shownChart.labels ?? {}}
                    target={() =>
                      card?.querySelector<HTMLElement>("[data-slot=answer-body]") ?? null
                    }
                    {...(source.download
                      ? { download: (format: "csv" | "xlsx") => source.download!(shown, format) }
                      : {})}
                    onDone={() => setDownloading(false)}
                  />
                </AnswerMenuPopover>
              ) : null}
            </AnswerMenu>
          </span>
        ) : null}
      </header>
      {adjusting && dataset ? (
        <AnswerControls
          dataset={dataset}
          query={query}
          onChange={(next) => setEdit({ of: answer, query: withoutFilters(next, page) })}
          locked={[...(source.lockedFilters ?? []), ...page.map((filter) => filter.left.name)]}
        />
      ) : null}
      <div data-slot="answer-body" className="py-1">
        {serverTable ? (
          <TileData
            tile={{
              id: `answer-${answer.answerId}`,
              ...tileFromAnswer({
                title: answer.title.slice(0, 120) || "Answer",
                dataset: answer.dataset,
                query,
                chart: shownChart,
              }),
            }}
            run={{ kind: "preview" }}
            runTile={source.runTile!}
            onRows={setTableRows}
            onLoading={setTableLoading}
          />
        ) : drawn ? (
          <ResultFrame
            loading={loading}
            error={
              error ? <QueryError message={error} code={errorCode} onRetry={retry} compact /> : null
            }
          >
            {drawn.table ? (
              <AnswerTable
                rows={drawn.rows}
                spec={drawn.spec}
                caption={answer.title}
                grain={grain}
              />
            ) : (
              <ChartView spec={drawn.spec} rows={drawn.rows} title={answer.title} grain={grain} />
            )}
            {/* Never pass a comparison or ranking over the first rows off as the whole result. */}
            {drawn.transformedFrom !== undefined ? (
              <p
                data-slot="answer-transformed-partial"
                className="mt-2 text-xs text-muted-foreground"
              >
                {firstRowsNote(drawn.transformedFrom)}
              </p>
            ) : /* Never pass a first page off as the whole result. */
            drawn.hasMore ? (
              <p data-slot="answer-partial" className="mt-2 text-xs text-muted-foreground">
                The first {drawn.rows.length.toLocaleString("en")} rows; more matched. Totals and
                shares here cover these rows only. Download for everything.
              </p>
            ) : null}
          </ResultFrame>
        ) : loading ? (
          <ChartSkeleton type={view} />
        ) : (
          <QueryError
            message={error}
            code={errorCode}
            onRetry={retry}
            {...(CHART_KINDS[chart.type]?.family === "number"
              ? { compact: true }
              : { height: CHART_HEIGHT })}
          />
        )}
      </div>
      {/* Where the host explains answers (Explain), the card doesn't describe its query too. */}
      {source.showQuery === false || showQuery === false || readings?.openTrace ? null : (
        <details className="group pt-1 text-base text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">
            How it&apos;s calculated
          </summary>
          <ul className="mt-1.5 space-y-0.5 pb-1">
            {describeQuery(query).map((line) => (
              <li key={line}>{line}</li>
            ))}
            {datasetNote ? <li data-slot="dataset-note">{datasetNote}</li> : null}
            {source.queryNote ? <li>{source.queryNote}</li> : null}
          </ul>
        </details>
      )}
      {hasFooterActions ? (
        <footer className="flex flex-wrap items-center gap-1 pt-1">
          {readings?.rate ? (
            <span data-slot="answer-thumbs" className="flex items-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Looks right"
                aria-pressed={rated === "up"}
                className={TOGGLE}
                onClick={() => rate("up")}
              >
                <ThumbUp aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Something's wrong"
                aria-pressed={rated === "down"}
                className={TOGGLE}
                onClick={() => {
                  rate("down");
                  // Straight to the explanation, where each step can be corrected.
                  if (readings.openTrace) readings.openTrace(original.answerId);
                  else readings.report?.(original.answerId);
                }}
              >
                <ThumbDown aria-hidden />
              </Button>
            </span>
          ) : null}
          {readings?.openTrace ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-slot="answer-explain"
              aria-pressed={readings.activeTrace === original.answerId}
              className={cn(TOGGLE, "gap-1 px-2")}
              onClick={() =>
                readings.activeTrace === original.answerId && readings.closeTrace
                  ? readings.closeTrace()
                  : readings.openTrace!(original.answerId)
              }
            >
              <Explain aria-hidden />
              Explain
            </Button>
          ) : null}
          {reply ? (
            <span data-slot="answer-reply" className="px-1 text-sm text-muted-foreground">
              {reply}
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-1">
            <AnswerActions
              canAdjust={Boolean(dataset)}
              adjusting={adjusting}
              onAdjust={() => setAdjusting((open) => !open)}
            />
          </span>
        </footer>
      ) : null}
      {saved && saved !== "saving" ? (
        saved.ok ? (
          <p role="status" className="py-1.5 text-base text-muted-foreground">
            {saved.text}
          </p>
        ) : (
          <ErrorNotice message={saved.text} className="py-1.5" />
        )
      ) : null}
    </section>
  );
}
