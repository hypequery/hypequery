import type {
  CommandResultSummary,
  DatabaseAdapter,
  QueryExecutionOptions,
  InsertExecutionOptions,
  InsertResultSummary,
} from './database-adapter.js';
import type { ClickHouseClient as NodeClickHouseClient } from '@clickhouse/client';
import type { ClickHouseClient as WebClickHouseClient } from '@clickhouse/client-web';
import type {
  ArrowCompression,
  ClickHouseAdapterConfig,
  IntegerJsonEncoding,
  ParameterBinding,
} from '../query-builder.js';
import { substituteParameters } from '../utils.js';
import type { CompiledStatement } from '../compiled/compiled-statement.js';
import { clickHouseStatementRequest, type ClickHouseStatementRequest } from '../compiled/query-params.js';
import { toCompiledStatement } from '../compiled/from-positional.js';
import { createSettingsChecker, type SettingsChecker } from '../utils/settings-policy.js';
import { settingsFromUrl } from '../utils/url-settings.js';
import { createJsonEachRowStream } from '../utils/streaming-helpers.js';
import { createByteStream } from '../utils/byte-stream.js';
import { EXCEPTION_TAG_HEADER } from '../utils/stream-exception.js';
import { withFormatClause } from '../utils/format-clause.js';
import {
  buildArrowStreamSettings,
  createReadonlyArrowCompressionError,
} from '../utils/arrow-compression.js';
import { assertSafeInsertIdentifiers } from '../utils/insert-identifiers.js';
import { consumeResultWithAbort } from '../utils/abortable-result.js';
import { throwIfAborted } from '../utils/abort.js';
import {
  createClickHouseClient,
  deriveClickHouseNamespace,
  type ClickHouseClient,
} from '../utils/clickhouse-adapter-config.js';
import {
  buildIntegerJsonSettings,
  createReadonlyIntegerJsonError,
} from '../utils/integer-json-encoding.js';
import {
  EXACT_SUMMARY_SETTINGS,
  readQueryStatistics,
  reportQueryStatistics,
} from '../utils/query-statistics.js';
import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import { toClientSettings } from '../utils/clickhouse-client-compat.js';

/**
 * The node and web clients return structurally different `ResultSet`s (the web
 * one lacks `log_error` and `Symbol.dispose`). Naming the union keeps it intact
 * through the readonly-guidance wrapper, which would otherwise infer only the
 * first member and reject the other.
 */
type QueryResultSet =
  | Awaited<ReturnType<NodeClickHouseClient['query']>>
  | Awaited<ReturnType<WebClickHouseClient['query']>>;

type ExecResult =
  | Awaited<ReturnType<NodeClickHouseClient['exec']>>
  | Awaited<ReturnType<WebClickHouseClient['exec']>>;

/** Arrow's end-of-stream marker: a continuation token and a zero length. */
const ARROW_END_OF_STREAM = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]);

interface AdapterSettingsAttempt {
  settings: ClickHouseSettings;
  adapterDefaultApplied: boolean;
}

type ReadonlyGuidance = (error: unknown, adapterDefaultApplied: boolean) => Error | undefined;

/** The SQL text sent to ClickHouse and, with server-side binding, its parameters. */
type StatementRequest = ClickHouseStatementRequest;

export class ClickHouseAdapter implements DatabaseAdapter {
  readonly name = 'clickhouse';
  readonly namespace?: string;
  private client: ClickHouseClient;
  /** Connection-level settings, so they can outrank the adapter's own defaults. */
  private readonly configSettings?: ClickHouseSettings;
  private readonly integerJsonEncoding: IntegerJsonEncoding;
  private readonly arrowCompression: ArrowCompression;
  private readonly parameterBinding: ParameterBinding;
  private readonly checkSettings: SettingsChecker;

  constructor(config: ClickHouseAdapterConfig) {
    this.namespace = deriveClickHouseNamespace(config);
    this.client = createClickHouseClient(config);
    this.configSettings = config.clickhouse_settings;
    this.integerJsonEncoding = config.integerJsonEncoding ?? 'quoted';
    this.arrowCompression = config.arrowCompression ?? 'none';
    this.parameterBinding = config.parameterBinding ?? 'client';
    this.checkSettings = createSettingsChecker(config.settingsPolicy);
    // The client also takes default settings from `ch_*` and
    // `clickhouse_setting_*` URL parameters, so check those with the object.
    this.checkSettings({
      ...settingsFromUrl('url' in config ? config.url : undefined),
      ...this.configSettings,
    } as ClickHouseSettings);
  }

  /**
   * Turns a positional call into the request ClickHouse receives: values
   * rendered into the SQL (`client`, the 2.x default) or sent as typed
   * `query_params` (`server`).
   */
  private positionalRequest(sql: string, params: unknown[]): StatementRequest {
    if (this.parameterBinding === 'server') {
      return clickHouseStatementRequest(toCompiledStatement(sql, params));
    }
    return { query: substituteParameters(sql, params) };
  }

  /**
   * Converts only rejections of an adapter-owned default setting into an
   * actionable configuration error. Caller-owned settings and unrelated
   * readonly failures retain their original error identity.
   */
  private async withReadonlyGuidance<T>(
    attempt: AdapterSettingsAttempt,
    guidance: ReadonlyGuidance,
    send: (settings: ClickHouseSettings) => Promise<T>,
  ): Promise<T> {
    try {
      return await send(attempt.settings);
    } catch (error) {
      throw guidance(error, attempt.adapterDefaultApplied) ?? error;
    }
  }

  private jsonSettings(optionSettings: ClickHouseSettings | undefined): AdapterSettingsAttempt {
    return buildIntegerJsonSettings(this.integerJsonEncoding, this.configSettings, optionSettings);
  }

  async query<T>(sql: string, params: unknown[] = [], options?: QueryExecutionOptions): Promise<T[]> {
    // The ClickHouse clients never check an already-aborted signal, so fail before sending anything.
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    return this.runJsonQuery<T>(this.positionalRequest(sql, params), options);
  }

  /** Runs a compiled query; its values are always sent as `query_params`. */
  async queryCompiled<T>(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<T[]> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    return this.runJsonQuery<T>(clickHouseStatementRequest(statement), options);
  }

  private async runJsonQuery<T>(request: StatementRequest, options?: QueryExecutionOptions): Promise<T[]> {
    const result = await this.sendJsonQuery(request, options, options?.onStatistics && EXACT_SUMMARY_SETTINGS);
    // The web client types `json()` as the union of every format's shape; with
    // `format: 'JSONEachRow'` it is always a row array.
    const rows = await consumeResultWithAbort(
      options?.abortSignal,
      result,
      () => result.json<T>() as Promise<T[]>,
    );
    if (options?.onStatistics) {
      reportQueryStatistics(options.onStatistics, readQueryStatistics(result.response_headers, result.query_id));
    }
    return rows;
  }

  private sendJsonQuery(
    request: StatementRequest,
    options?: QueryExecutionOptions,
    httpSettings?: typeof EXACT_SUMMARY_SETTINGS,
  ): Promise<QueryResultSet> {
    return this.withReadonlyGuidance<QueryResultSet>(
      this.jsonSettings(options?.clickhouseSettings),
      createReadonlyIntegerJsonError,
      clickhouseSettings =>
        this.client.query({
          ...request,
          // Parameters go in the URL, which ClickHouse caps at 1 MiB; let the
          // client move them to the request body when they are too long for it.
          ...(request.query_params ? { use_multipart_params_auto: true } : {}),
          format: 'JSONEachRow',
          clickhouse_settings: { ...toClientSettings(clickhouseSettings), ...httpSettings },
          query_id: options?.queryId,
          abort_signal: options?.abortSignal,
        }),
    );
  }

  async stream<T>(sql: string, params: unknown[] = [], options?: QueryExecutionOptions): Promise<ReadableStream<T[]>> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    return this.openJsonStream<T>(this.positionalRequest(sql, params), options);
  }

  /** Streams a compiled query's rows; its values are always sent as `query_params`. */
  async streamCompiled<T>(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<ReadableStream<T[]>> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    return this.openJsonStream<T>(clickHouseStatementRequest(statement), options);
  }

  private async openJsonStream<T>(request: StatementRequest, options?: QueryExecutionOptions): Promise<ReadableStream<T[]>> {
    const result = await this.sendJsonQuery(request, options);
    const stream = result.stream();
    return createJsonEachRowStream<T>(stream as NodeJS.ReadableStream, options?.abortSignal);
  }

  /**
   * Streams the result as uncompressed Arrow IPC stream bytes. Batches are
   * uncompressed by default because JavaScript Arrow readers ship without the
   * LZ4 codec ClickHouse would otherwise use; a connection-level
   * `output_format_arrow_compression_method` outranks that default, a per-call
   * one outranks both, and `arrowCompression: 'server-default'` omits it. Use
   * HTTP response compression to shrink the transfer instead.
   *
   * The format is requested with a `FORMAT ArrowStream` clause rather than the
   * `default_format` setting, which `readonly = 1` users may not change; a
   * trailing `;` or comment is dropped first.
   *
   * A body that ends without Arrow's end-of-stream marker fails the stream, so
   * a mid-stream failure is caught even on servers before 25.11, which send no
   * exception tag; ClickHouse's own error is recovered where it can be.
   */
  async streamArrow(sql: string, params: unknown[] = [], options?: QueryExecutionOptions): Promise<ReadableStream<Uint8Array>> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    return this.openArrowStream(this.positionalRequest(sql, params), options);
  }

  /** Streams a compiled query as Arrow IPC bytes; see {@link streamArrow}. */
  async streamArrowCompiled(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<ReadableStream<Uint8Array>> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    return this.openArrowStream(clickHouseStatementRequest(statement), options);
  }

  private async openArrowStream(request: StatementRequest, options?: QueryExecutionOptions): Promise<ReadableStream<Uint8Array>> {
    const finalRequest: StatementRequest = { ...request, query: withFormatClause(request.query, 'ArrowStream') };
    // A caller-supplied client does not carry the adapter's connection-level
    // settings, so they are merged here, as query() and stream() do.
    const attempt = buildArrowStreamSettings(
      this.arrowCompression,
      this.configSettings,
      options?.clickhouseSettings,
    );
    const result = await this.withReadonlyGuidance<ExecResult>(
      attempt,
      createReadonlyArrowCompressionError,
      clickhouseSettings =>
        this.client.exec({
          ...finalRequest,
          clickhouse_settings: toClientSettings(clickhouseSettings),
          query_id: options?.queryId,
          abort_signal: options?.abortSignal,
        }),
    );
    const tag = result.response_headers[EXCEPTION_TAG_HEADER];
    return createByteStream(result.stream as NodeJS.ReadableStream | ReadableStream<Uint8Array>, {
      exceptionTag: typeof tag === 'string' ? tag : undefined,
      endMarker: ARROW_END_OF_STREAM,
      abortSignal: options?.abortSignal,
    });
  }

  async insert<T extends Record<string, unknown>>(
    table: string,
    rows: T[],
    options?: InsertExecutionOptions
  ): Promise<InsertResultSummary> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    assertSafeInsertIdentifiers(table, options?.columns);
    const result = await this.client.insert({
      table,
      values: rows,
      format: 'JSONEachRow',
      ...(options?.columns && options.columns.length > 0
        ? { columns: options.columns as [string, ...string[]] }
        : {}),
      clickhouse_settings: toClientSettings({
        // Lets ISO-8601 timestamps (JSON.stringify'd Date values) parse into DateTime columns.
        date_time_input_format: 'best_effort',
        ...options?.clickhouseSettings,
      }),
      query_id: options?.queryId,
      abort_signal: options?.abortSignal,
    });
    return {
      queryId: result.query_id,
      executed: result.executed,
      summary: result.summary,
    };
  }

  /**
   * Runs a statement that returns no rows (DDL, `SYSTEM`, `OPTIMIZE`, …) with
   * its values sent as `query_params`.
   */
  async command(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<CommandResultSummary> {
    throwIfAborted(options?.abortSignal);
    this.checkSettings(options?.clickhouseSettings);
    const settings = { ...this.configSettings, ...options?.clickhouseSettings };
    const result = await this.client.command({
      ...clickHouseStatementRequest(statement),
      clickhouse_settings: toClientSettings(settings),
      query_id: options?.queryId,
      abort_signal: options?.abortSignal,
    });
    return { queryId: result.query_id };
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  /**
   * Renders values into the SQL for display and for callers of the positional
   * contract. With `parameterBinding: 'server'` this is not what ClickHouse
   * receives: it gets the SQL with `{hq_pN:Type}` placeholders and the values
   * as `query_params`.
   */
  render(sql: string, params: unknown[] = []): string {
    return substituteParameters(sql, params);
  }
}

export function createClickHouseAdapter(config: ClickHouseAdapterConfig): DatabaseAdapter {
  return new ClickHouseAdapter(config);
}
