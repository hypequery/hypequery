/** Stable domains: never populate these from user-provided names or messages. */
export const COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21-100', '101+'] as const;
export const DURATION_BUCKETS = ['<100ms', '100ms-1s', '1s-10s', '10s-1m', '1m-10m', '10m-1h', '1h+'] as const;
export const ERROR_CODES = [
  'unknown', 'connection_failed', 'auth_failed', 'entrypoint_not_found', 'compile_error',
  'prompt_cancelled', 'validation_failed', 'cloud_network_error', 'cloud_rejected',
  'not_installed', 'engine_error', 'no_tables', 'no_datasets', 'tenant_required',
  'load_error', 'output_missing', 'output_out_of_date', 'unknown_command', 'unknown_option',
] as const;
export const OUTCOMES = ['success', 'failure', 'cancelled', 'interrupted'] as const;
export const DATABASES = ['clickhouse', 'chdb', 'postgres', 'bigquery', 'unknown'] as const;
export const COMMANDS = [
  'init', 'dev', 'mcp', 'generate', 'generate:types', 'generate:datasets',
  'generate:manifest', 'generate:client', 'export:client-contract', 'check', 'login', 'logout', 'deploy', 'deployment:build',
  'deployment:validate', 'deployment:release', 'deployment:submit', 'deployment:status',
  'pull', 'diff', 'help', 'version', 'telemetry', 'skill', 'examples', 'create', 'schema', 'onboard',
  'mcp:install', 'start', 'doctor', 'next', 'upgrade', 'cloud-operation', 'unknown',
] as const;
export type TelemetryCommand = typeof COMMANDS[number];
/**
 * Public registry slugs (hypequery.com/examples). `create` records one only when
 * it names a registry entry; any other input becomes `other`. Kept in sync with
 * website-next/src/data/examples-registry.json by catalog.test.ts.
 */
export const EXAMPLE_SLUGS = [
  'async-inserts-node', 'chdb-embedded-analytics', 'clickhouse-docker-compose', 'clickhouse-rest-api-openapi',
  'clickhouse-vs-postgres-app-analytics', 'cursor-pagination', 'dictionary-lookups', 'django-analytics',
  'fastapi-analytics-api', 'funnel-windowfunnel', 'grouparray-user-timelines', 'in-app-analytics-agent', 'iso-week-bucketing',
  'materialized-view-rollups', 'mcp-agent-analytics', 'mcp-agent-analytics-python', 'multi-tenant-embedded-analytics',
  'multiif-bucketing', 'nextjs-dashboard', 'p95-latency', 'postgres-app-clickhouse-analytics',
  'projection-for-dataset-queries', 'refreshable-materialized-views', 'replacingmergetree-upserts', 'retention-cohorts',
  'sessionization', 'streamlit-dashboard', 'top-n-per-group-limit-by', 'ttl-data-retention', 'usage-based-billing',
  'other',
] as const;
export const EXAMPLE_KINDS = ['example', 'recipe', 'guide'] as const;

/** Canonical long names, including negated flags. Values and aliases never leave the CLI. */
export const COMMAND_FLAGS = {
  init: ['--path', '--style', '--database', '--chdb-path', '--auth', '--all-tables', '--tables', '--exclude-tables', '--no-example', '--no-interactive', '--force', '--skip-connection'],
  dev: ['--port', '--hostname', '--no-watch', '--no-cache', '--cache', '--redis-url', '--open', '--cors', '--path', '--quiet'],
  mcp: ['--path', '--tenant', '--self-test', '--url', '--client-contract-url', '--http', '--port', '--host', '--allowed-hosts', '--allowed-origins', '--resource', '--authorization-servers', '--required-scopes'],
  generate: ['--output', '--path', '--tables', '--database', '--chdb-path', '--check'],
  'generate:types': ['--output', '--path', '--tables', '--database', '--chdb-path', '--check'],
  'generate:datasets': ['--output', '--path', '--tables', '--exclude-tables', '--tenant-column', '--database', '--force', '--check', '--diff'],
  'generate:manifest': ['--output'],
  'generate:client': ['--output', '--check', '--force', '--cloud', '--project', '--environment', '--endpoint'],
  'export:client-contract': ['--output', '--stdout', '--check', '--force'],
  check: ['--path', '--database', '--tenant'],
  login: ['--cloud-url', '--environment', '--device', '--project', '--capabilities', '--no-wait'],
  'mcp:install': ['--agent', '--scope', '--hosted', '--force', '--dry-run', '--remove', '--tenant'],
  start: ['--hosted', '--agent', '--scope', '--no-mcp', '--no-skills', '--dry-run', '--tenant'],
  doctor: [],
  next: [],
  upgrade: ['--write', '--check'],
  logout: [],
  deploy: ['--bundle-output', '--release-output', '--project', '--environment', '--no-source', '--endpoint', '--replace-restored', '--take-ownership', '--mcp-config', '--draft', '--client'],
  'deployment:build': ['--bundle-output', '--no-source'],
  'deployment:validate': [],
  'deployment:release': ['--project', '--environment', '--output'],
  'deployment:submit': ['--release', '--endpoint', '--replace-restored', '--take-ownership', '--draft'],
  'deployment:status': ['--project', '--environment', '--endpoint', '--mcp-config'],
  pull: ['--output', '--project', '--environment', '--endpoint'],
  diff: ['--project', '--environment', '--endpoint'],
  skill: ['--agent', '--scope', '--force', '--check'],
  examples: ['--kind'],
  create: ['--yes', '--dir', '--no-install', '--no-seed', '--tag'],
  schema: ['--databases', '--tables', '--samples'],
  onboard: ['--databases', '--tables', '--samples', '--no-query-history', '--join'],
  'cloud-operation': ['--project', '--yes', '--input-json'],
  help: [], version: [], telemetry: [], unknown: [],
} as const satisfies Record<TelemetryCommand, readonly string[]>;
export const GLOBAL_FLAGS = ['--no-telemetry', '--json', '--no-input', '--help', '--version'] as const;
/** Options that consume the next argument as their value; that value is never a flag. */
export const VALUE_FLAGS = {
  init: ['--path', '--style', '--database', '--chdb-path', '--auth', '--tables', '--exclude-tables'],
  dev: ['--port', '--hostname', '--cache', '--redis-url', '--path'],
  mcp: ['--path', '--tenant', '--url', '--client-contract-url', '--port', '--host', '--allowed-hosts', '--allowed-origins', '--resource', '--authorization-servers', '--required-scopes'],
  generate: ['--output', '--path', '--tables', '--database', '--chdb-path'],
  'generate:types': ['--output', '--path', '--tables', '--database', '--chdb-path'],
  'generate:datasets': ['--output', '--path', '--tables', '--exclude-tables', '--tenant-column', '--database'],
  'generate:manifest': ['--output'],
  'generate:client': ['--output', '--project', '--environment', '--endpoint'],
  'export:client-contract': ['--output'],
  check: ['--path', '--database', '--tenant'],
  login: ['--cloud-url', '--environment', '--project', '--capabilities'],
  logout: [],
  'mcp:install': ['--agent', '--scope', '--tenant'],
  start: ['--agent', '--scope', '--tenant'],
  doctor: [],
  next: [],
  upgrade: [],
  deploy: ['--bundle-output', '--release-output', '--project', '--environment', '--endpoint', '--draft', '--client'],
  'deployment:build': ['--bundle-output'],
  'deployment:validate': [],
  'deployment:release': ['--project', '--environment', '--output'],
  'deployment:submit': ['--release', '--endpoint', '--draft'],
  'deployment:status': ['--project', '--environment', '--endpoint'],
  pull: ['--output', '--project', '--environment', '--endpoint'],
  diff: ['--project', '--environment', '--endpoint'],
  skill: ['--agent', '--scope'],
  examples: ['--kind'],
  create: ['--dir', '--tag'],
  schema: ['--databases', '--tables', '--samples'],
  onboard: ['--databases', '--tables', '--samples', '--join'],
  'cloud-operation': ['--project', '--input-json'],
  help: [], version: [], telemetry: [], unknown: [],
} as const satisfies { [C in TelemetryCommand]: readonly typeof COMMAND_FLAGS[C][number][] };
export type TelemetryFlag = typeof COMMAND_FLAGS[TelemetryCommand][number] | typeof GLOBAL_FLAGS[number];
export const SHORT_FLAGS = { '-o': '--output', '-p': '--port', '-h': '--hostname', '-q': '--quiet', '-y': '--yes', '-V': '--version' } as const;
export const HYPEQUERY_PACKAGES = ['@hypequery/clickhouse', '@hypequery/datasets', '@hypequery/serve', '@hypequery/react', '@hypequery/cli', '@hypequery/mcp', '@hypequery/protocol', '@hypequery/protocol-conformance', '@hypequery/deployment'] as const;
export const WARNING_CODES = ['tenant-key-candidate', 'tenant-column-missing'] as const;
export const TYPE_FAMILIES = ['AggregateFunction', 'SimpleAggregateFunction', 'Variant', 'Dynamic', 'Object', 'JSON', 'Nested', 'Tuple', 'Map', 'Array', 'Nullable', 'LowCardinality', 'Decimal', 'Enum', 'DateTime', 'DateTime64', 'unknown'] as const;
