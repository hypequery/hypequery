/**
 * `@hypequery/datasets/schemas`: Zod-backed query schemas and agent tools.
 *
 * Everything here builds or reads Zod schemas. It lives apart from the root
 * entry so that defining and querying datasets never loads Zod. Zod stays a
 * regular dependency: these schemas need Zod 4, and an optional peer would
 * stop npm installing the package beside an app's own Zod 3.
 */

// Agent/tool metadata
export {
  generateDatasetTools,
  toOpenAITools,
  toAISDKTools,
  toMcpTools,
} from './tools.js';
export type {
  AISDKToolDefinition,
  DatasetToolAnalytics,
  DatasetToolMode,
  GenerateDatasetToolsOptions,
  JsonSchema,
  McpToolDefinition,
  OpenAIToolDefinition,
  SemanticToolDefinition,
} from './tools.js';

// Canonical semantic query schemas shared by Serve, MCP, and agent adapters.
export {
  buildDatasetInputSchema,
  buildCanonicalSemanticQuerySchemas,
  toSemanticJsonSchema,
  DEFAULT_SEMANTIC_QUERY_SCHEMA_LIMITS,
  buildDatasetInputProtocolSchema,
} from './semantic-query-schema.js';
export type {
  CanonicalSemanticQuerySchemas,
  SemanticQuerySchemaLimits,
  SemanticQuerySchemaOptions,
  SemanticQuerySchemaSource,
} from './semantic-query-schema.js';

// Zod to RFC 0004 protocol schemas, for Zod 3 or Zod 4 input.
export { ProtocolSchemaAdapterError, zodToProtocolSchema } from './protocol-schema-adapter.js';
export type { AnyZodSchema } from './utils/zod-schema-version.js';

// Client-contract query schemas.
export { buildClientContractQuerySchemas } from './client-contract/query-schema.js';
export type { ClientContractQuerySchemas, ClientEndpointQuerySchema } from './client-contract/query-schema.js';
