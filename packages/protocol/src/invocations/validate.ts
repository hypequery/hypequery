import { ProtocolExpressionError, validateProtocolSemanticQuery } from '../expressions/index.js';
import { isProtocolEventOperationKind, validateProtocolEventOperation } from '../event-operations/index.js';
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from './failure-messages.js';
import { invocationError } from './errors.js';
import { resolveSemanticInvocationLimits } from './limits.js';
import { semanticInvocationVersion } from './version.js';
import type {
  ProtocolSemanticInvocation,
  ProtocolSemanticInvocationV2,
  ProtocolSemanticInvocationBudget,
  ProtocolSemanticInvocationFailure,
  ProtocolSemanticInvocationLimits,
  ProtocolSemanticInvocationMeta,
  ProtocolSemanticInvocationOperation,
  ProtocolSemanticInvocationOptions,
  ProtocolSemanticInvocationResult,
  ProtocolSemanticInvocationRow,
  ProtocolSemanticInvocationTarget,
} from './types.js';

type DataRecord = Record<string, unknown>;
type Limits = Readonly<ProtocolSemanticInvocationLimits>;

const HEX64_PATTERN = /^[0-9a-f]{64}$/;
const FAILURE_CATEGORIES = [
  'configuration-invalid',
  'not-found',
  'unauthenticated',
  'forbidden',
  'tenant-required',
  'input-invalid',
  'budget-exceeded',
  'cancelled',
  'stale-activation',
  'unsupported-capability',
  'executor-unavailable',
  'executor-failed',
  'output-invalid',
] as const;
const FAILURE_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const textEncoder = new TextEncoder();

function requireRecord(input: unknown, path: string): DataRecord {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    invocationError('HQ_INVOCATION_TYPE', path);
  }
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) {
    invocationError('HQ_INVOCATION_UNSAFE_OBJECT', path);
  }
  if (Object.getOwnPropertySymbols(input).length > 0) {
    invocationError('HQ_INVOCATION_UNSAFE_OBJECT', path);
  }
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(input))) {
    if (!descriptor.enumerable || !('value' in descriptor)) {
      invocationError('HQ_INVOCATION_UNSAFE_OBJECT', path);
    }
  }
  return input as DataRecord;
}

function requireArray(input: unknown, path: string, maximum: number): readonly unknown[] {
  if (!Array.isArray(input)) invocationError('HQ_INVOCATION_TYPE', path);
  if (input.length > maximum) invocationError('HQ_INVOCATION_TOO_MANY_ITEMS', path);
  if (Object.getPrototypeOf(input) !== Array.prototype || Object.getOwnPropertySymbols(input).length > 0) {
    invocationError('HQ_INVOCATION_UNSAFE_OBJECT', path);
  }
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Object.keys(descriptors).length !== input.length + 1) {
    invocationError('HQ_INVOCATION_UNSAFE_OBJECT', path);
  }
  for (let index = 0; index < input.length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      invocationError('HQ_INVOCATION_UNSAFE_OBJECT', path);
    }
  }
  return input;
}

function exactFields(
  value: DataRecord,
  required: readonly string[],
  optional: readonly string[],
  path: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invocationError('HQ_INVOCATION_UNKNOWN_FIELD', `${path}.${key}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) invocationError('HQ_INVOCATION_TYPE', `${path}.${key}`);
  }
}

function freezeRecord(entries: Record<string, unknown>): DataRecord {
  return Object.freeze(Object.assign(Object.create(null), entries)) as DataRecord;
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function boundedText(value: unknown, path: string, maximum: number): string {
  if (typeof value !== 'string') invocationError('HQ_INVOCATION_TYPE', path);
  if (value.length > maximum || textEncoder.encode(value).byteLength > maximum) {
    invocationError('HQ_INVOCATION_TOO_LARGE', path);
  }
  if (hasControlCharacter(value)) invocationError('HQ_INVOCATION_INVALID_VALUE', path);
  return value;
}

function boundedInteger(value: unknown, path: string, maximum: number): number {
  if (typeof value !== 'number') invocationError('HQ_INVOCATION_TYPE', path);
  if (!Number.isSafeInteger(value) || value < 1) {
    invocationError('HQ_INVOCATION_INVALID_VALUE', path);
  }
  if (value > maximum) invocationError('HQ_INVOCATION_TOO_LARGE', path);
  return value;
}

function nonNegativeInteger(value: unknown, path: string, maximum: number): number {
  if (typeof value !== 'number') invocationError('HQ_INVOCATION_TYPE', path);
  if (!Number.isSafeInteger(value) || value < 0) {
    invocationError('HQ_INVOCATION_INVALID_VALUE', path);
  }
  if (value > maximum) invocationError('HQ_INVOCATION_TOO_LARGE', path);
  return value;
}

function requireBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invocationError('HQ_INVOCATION_TYPE', path);
  return value;
}

function activationRevision(value: unknown, path: string): string {
  if (typeof value !== 'string') invocationError('HQ_INVOCATION_TYPE', path);
  if (!HEX64_PATTERN.test(value)) invocationError('HQ_INVOCATION_INVALID_VALUE', path);
  return value;
}

function requireVersion(value: DataRecord, kind: string, path: string, version: 1 | 2 = 1): void {
  if (value.kind !== kind) {
    if (typeof value.kind !== 'string') invocationError('HQ_INVOCATION_TYPE', `${path}.kind`);
    invocationError('HQ_INVOCATION_INVALID_VALUE', `${path}.kind`);
  }
  if (value.version !== version) {
    if (typeof value.version !== 'number') invocationError('HQ_INVOCATION_TYPE', `${path}.version`);
    invocationError('HQ_INVOCATION_INVALID_VERSION', `${path}.version`);
  }
}

function target(input: unknown, path: string, limits: Limits): ProtocolSemanticInvocationTarget {
  const value = requireRecord(input, path);
  exactFields(value, ['project', 'environment'], [], path);
  const result: Record<string, string> = {};
  for (const key of ['project', 'environment']) {
    const text = boundedText(value[key], `${path}.${key}`, limits.maxTextBytes);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(text)) {
      invocationError('HQ_INVOCATION_INVALID_VALUE', `${path}.${key}`);
    }
    result[key] = text;
  }
  return freezeRecord(result) as unknown as ProtocolSemanticInvocationTarget;
}

function budget(input: unknown, path: string, limits: Limits): ProtocolSemanticInvocationBudget {
  const value = requireRecord(input, path);
  exactFields(value, [], ['deadlineMs', 'maxRows', 'maxResponseBytes'], path);
  const result: Record<string, number> = {};
  if (value.deadlineMs !== undefined) {
    result.deadlineMs = boundedInteger(value.deadlineMs, `${path}.deadlineMs`, limits.maxDeadlineMs);
  }
  if (value.maxRows !== undefined) {
    result.maxRows = boundedInteger(value.maxRows, `${path}.maxRows`, limits.maxRows);
  }
  if (value.maxResponseBytes !== undefined) {
    result.maxResponseBytes = boundedInteger(
      value.maxResponseBytes,
      `${path}.maxResponseBytes`,
      limits.maxResponseBytes,
    );
  }
  // An empty budget is indistinguishable from omitting the field, and two
  // encodings of the same request are not portable.
  if (Object.keys(result).length === 0) invocationError('HQ_INVOCATION_INVALID_VALUE', path);
  return freezeRecord(result) as unknown as ProtocolSemanticInvocationBudget;
}

/** Validate one dataset or metric invocation request. */
export function validateProtocolSemanticInvocation(
  input: unknown,
  options: ProtocolSemanticInvocationOptions = {},
): ProtocolSemanticInvocation {
  return validateInvocation(input, options, 1) as ProtocolSemanticInvocation;
}

/**
 * Validate a semantic invocation 2 request (RFC 0015): identical to version 1
 * except that `operation` is validated under expression extension 2.
 *
 * Under the lowest-version rule, a request whose operation uses no extension 2
 * feature (a segment, a sub-day grain, or a relationship measure) must be sent
 * as version 1, and is rejected here.
 */
export function validateProtocolSemanticInvocationV2(
  input: unknown,
  options: ProtocolSemanticInvocationOptions = {},
): ProtocolSemanticInvocationV2 {
  const invocation = validateInvocation(input, options, 2) as ProtocolSemanticInvocationV2;
  if (semanticInvocationVersion(invocation.operation) !== 2) {
    invocationError('HQ_INVOCATION_INVALID_VERSION', '$.version');
  }
  return invocation;
}

/** The envelope around an operation that `toSemanticInvocation` wraps. */
export interface ProtocolSemanticInvocationEnvelope {
  readonly target: ProtocolSemanticInvocationTarget;
  readonly activationRevision?: string;
  readonly budget?: ProtocolSemanticInvocationBudget;
  readonly correlationId?: string;
}

/**
 * Wrap `operation` in a validated semantic invocation at the lowest version
 * that can carry it (RFC 0030): invocation 2 when it uses an expression
 * extension 2 feature, invocation 1 otherwise.
 */
export function toSemanticInvocation(
  operation: ProtocolSemanticInvocationOperation,
  envelope: ProtocolSemanticInvocationEnvelope,
  options: ProtocolSemanticInvocationOptions = {},
): ProtocolSemanticInvocation | ProtocolSemanticInvocationV2 {
  const record = {
    kind: 'hypequery-semantic-invocation',
    version: semanticInvocationVersion(operation),
    target: envelope.target,
    operation,
    ...(envelope.activationRevision !== undefined ? { activationRevision: envelope.activationRevision } : {}),
    ...(envelope.budget !== undefined ? { budget: envelope.budget } : {}),
    ...(envelope.correlationId !== undefined ? { correlationId: envelope.correlationId } : {}),
  };
  return record.version === 2
    ? validateProtocolSemanticInvocationV2(record, options)
    : validateProtocolSemanticInvocation(record, options);
}

function validateInvocation(
  input: unknown,
  options: ProtocolSemanticInvocationOptions,
  version: 1 | 2,
): ProtocolSemanticInvocation | ProtocolSemanticInvocationV2 {
  const limits = resolveSemanticInvocationLimits(options);
  const value = requireRecord(input, '$');
  exactFields(
    value,
    ['kind', 'version', 'target', 'operation'],
    ['activationRevision', 'budget', 'correlationId'],
    '$',
  );
  requireVersion(value, 'hypequery-semantic-invocation', '$', version);

  const result: Record<string, unknown> = {
    kind: 'hypequery-semantic-invocation',
    version,
    target: target(value.target, '$.target', limits),
    operation: semanticQuery(value.operation, '$.operation', version),
  };
  if (value.activationRevision !== undefined) {
    result.activationRevision = activationRevision(
      value.activationRevision,
      '$.activationRevision',
    );
  }
  if (value.budget !== undefined) result.budget = budget(value.budget, '$.budget', limits);
  if (value.correlationId !== undefined) {
    result.correlationId = boundedText(
      value.correlationId,
      '$.correlationId',
      limits.maxTextBytes,
    );
  }
  return freezeRecord(result) as unknown as ProtocolSemanticInvocation;
}

function semanticQuery(input: unknown, path: string, version: 1 | 2) {
  // Read `kind` from its descriptor so dispatch never runs a getter; the
  // chosen validator then rejects an accessor-bearing object as unsafe.
  const descriptor = typeof input === 'object' && input !== null
    ? Object.getOwnPropertyDescriptor(input, 'kind')
    : undefined;
  const kind = descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
  // RFC 0027 operations use no extension 2 feature, so under the
  // lowest-version rule they are invocation 1 only.
  if (isProtocolEventOperationKind(kind) && version === 2) {
    invocationError('HQ_INVOCATION_INVALID_VERSION', '$.version');
  }
  try {
    if (isProtocolEventOperationKind(kind)) return validateProtocolEventOperation(input);
    // Invocation 2 carries expression extension 2 (RFC 0015).
    return validateProtocolSemanticQuery(input, { extension: version });
  } catch (error) {
    if (error instanceof ProtocolExpressionError) {
      invocationError('HQ_INVOCATION_INVALID_VALUE', path);
    }
    throw error;
  }
}

function row(input: unknown, path: string, limits: Limits): ProtocolSemanticInvocationRow {
  const value = requireRecord(input, path);
  const keys = Object.keys(value);
  if (keys.length > limits.maxColumnsPerRow) {
    invocationError('HQ_INVOCATION_TOO_MANY_ITEMS', path);
  }
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const cell = value[key];
    const cellPath = `${path}.${key}`;
    if (cell === null || typeof cell === 'boolean') {
      result[key] = cell;
    } else if (typeof cell === 'number') {
      // A non-finite number has no portable JSON encoding.
      if (!Number.isFinite(cell)) invocationError('HQ_INVOCATION_INVALID_VALUE', cellPath);
      result[key] = cell;
    } else if (typeof cell === 'string') {
      if (textEncoder.encode(cell).byteLength > limits.maxValueBytes) {
        invocationError('HQ_INVOCATION_TOO_LARGE', cellPath);
      }
      if (hasControlCharacter(cell)) invocationError('HQ_INVOCATION_INVALID_VALUE', cellPath);
      result[key] = cell;
    } else {
      invocationError('HQ_INVOCATION_TYPE', cellPath);
    }
  }
  return freezeRecord(result) as unknown as ProtocolSemanticInvocationRow;
}

function meta(
  input: unknown,
  path: string,
  limits: Limits,
  rowCount: number,
): ProtocolSemanticInvocationMeta {
  const value = requireRecord(input, path);
  exactFields(value, ['rowCount'], ['pagination', 'calculations'], path);
  const declared = nonNegativeInteger(value.rowCount, `${path}.rowCount`, limits.maxRows);
  // A rowCount that disagrees with the rows it describes is a broken result,
  // not a hint — the caller would page or aggregate on a false total.
  if (declared !== rowCount) invocationError('HQ_INVOCATION_INVALID_VALUE', `${path}.rowCount`);

  const result: Record<string, unknown> = { rowCount: declared };
  if (value.pagination !== undefined) {
    const paginationPath = `${path}.pagination`;
    const pagination = requireRecord(value.pagination, paginationPath);
    exactFields(pagination, ['limit', 'offset', 'hasMore'], [], paginationPath);
    result.pagination = freezeRecord({
      limit: boundedInteger(pagination.limit, `${paginationPath}.limit`, limits.maxRows),
      offset: nonNegativeInteger(
        pagination.offset,
        `${paginationPath}.offset`,
        Number.MAX_SAFE_INTEGER,
      ),
      hasMore: requireBoolean(pagination.hasMore, `${paginationPath}.hasMore`),
    });
  }
  if (value.calculations !== undefined) {
    result.calculations = calculationColumns(value.calculations, `${path}.calculations`);
  }
  return freezeRecord(result) as unknown as ProtocolSemanticInvocationMeta;
}

const CALCULATION_COLUMN_KINDS: ReadonlySet<string> = new Set([
  'filter', 'shift', 'window', 'formula', 'rank', 'share', 'total', 'nested',
]);
const MAX_CALCULATION_COLUMNS = 1000;
const MAX_CALCULATION_NAME = 512;

/** RFC 0026 `meta.calculations`: the typed output columns calculations added. */
function calculationColumns(input: unknown, path: string): readonly DataRecord[] {
  const values = requireArray(input, path, MAX_CALCULATION_COLUMNS);
  const seen = new Set<string>();
  return Object.freeze(values.map((item, index) => {
    const itemPath = `${path}[${index}]`;
    const value = requireRecord(item, itemPath);
    exactFields(value, ['name', 'kind', 'calculation', 'type'], ['measure', 'format'], itemPath);
    const name = boundedText(value.name, `${itemPath}.name`, MAX_CALCULATION_NAME);
    if (seen.has(name)) invocationError('HQ_INVOCATION_INVALID_VALUE', `${itemPath}.name`);
    seen.add(name);
    const kind = boundedText(value.kind, `${itemPath}.kind`, MAX_CALCULATION_NAME);
    if (!CALCULATION_COLUMN_KINDS.has(kind)) invocationError('HQ_INVOCATION_INVALID_VALUE', `${itemPath}.kind`);
    const type = boundedText(value.type, `${itemPath}.type`, MAX_CALCULATION_NAME);
    if (type !== 'number' && type !== 'integer') invocationError('HQ_INVOCATION_INVALID_VALUE', `${itemPath}.type`);
    const column: Record<string, unknown> = {
      name,
      kind,
      calculation: boundedText(value.calculation, `${itemPath}.calculation`, MAX_CALCULATION_NAME),
    };
    if (value.measure !== undefined) column.measure = boundedText(value.measure, `${itemPath}.measure`, MAX_CALCULATION_NAME);
    column.type = type;
    if (value.format !== undefined) {
      if (value.format !== 'ratio') invocationError('HQ_INVOCATION_INVALID_VALUE', `${itemPath}.format`);
      column.format = value.format;
    }
    return freezeRecord(column);
  }));
}

/** Validate a successful invocation result before it is returned or cached. */
export function validateProtocolSemanticInvocationResult(
  input: unknown,
  options: ProtocolSemanticInvocationOptions = {},
): ProtocolSemanticInvocationResult {
  const limits = resolveSemanticInvocationLimits(options);
  const value = requireRecord(input, '$');
  exactFields(value, ['kind', 'version', 'activationRevision', 'data', 'meta'], [], '$');
  requireVersion(value, 'hypequery-semantic-invocation-result', '$');

  const rows = requireArray(value.data, '$.data', limits.maxRows);
  const data = Object.freeze(
    rows.map((entry, index) => row(entry, `$.data[${index}]`, limits)),
  );
  return freezeRecord({
    kind: 'hypequery-semantic-invocation-result',
    version: 1,
    activationRevision: activationRevision(value.activationRevision, '$.activationRevision'),
    data,
    meta: meta(value.meta, '$.meta', limits, data.length),
  }) as unknown as ProtocolSemanticInvocationResult;
}

/** Validate a failed invocation before it crosses a trust boundary. */
export function validateProtocolSemanticInvocationFailure(
  input: unknown,
  options: ProtocolSemanticInvocationOptions = {},
): ProtocolSemanticInvocationFailure {
  const limits = resolveSemanticInvocationLimits(options);
  const value = requireRecord(input, '$');
  exactFields(
    value,
    ['kind', 'version', 'category', 'code', 'message', 'retryable', 'relist'],
    ['path', 'activationRevision'],
    '$',
  );
  requireVersion(value, 'hypequery-semantic-invocation-failure', '$');

  if (typeof value.category !== 'string') invocationError('HQ_INVOCATION_TYPE', '$.category');
  if (!(FAILURE_CATEGORIES as readonly string[]).includes(value.category)) {
    invocationError('HQ_INVOCATION_INVALID_VALUE', '$.category');
  }
  const message = boundedText(value.message, '$.message', limits.maxMessageBytes);
  if (message !== PROTOCOL_SEMANTIC_FAILURE_MESSAGES[value.category as keyof typeof PROTOCOL_SEMANTIC_FAILURE_MESSAGES]) {
    invocationError('HQ_INVOCATION_INVALID_VALUE', '$.message');
  }
  const code = boundedText(value.code, '$.code', limits.maxTextBytes);
  if (!FAILURE_CODE_PATTERN.test(code)) invocationError('HQ_INVOCATION_INVALID_VALUE', '$.code');

  const result: Record<string, unknown> = {
    kind: 'hypequery-semantic-invocation-failure',
    version: 1,
    category: value.category,
    code,
    message,
    retryable: requireBoolean(value.retryable, '$.retryable'),
    relist: requireBoolean(value.relist, '$.relist'),
  };
  if (value.path !== undefined) {
    result.path = boundedText(value.path, '$.path', limits.maxTextBytes);
  }
  if (value.activationRevision !== undefined) {
    result.activationRevision = activationRevision(
      value.activationRevision,
      '$.activationRevision',
    );
  }
  return freezeRecord(result) as unknown as ProtocolSemanticInvocationFailure;
}
