import { isDatabaseUnreachable } from './utils/database-connection-errors.js';
import { z } from 'zod';
import { isServeStreamBody, type ServeStreamBody } from './utils/stream-body.js';
import { observeStreamBody } from './utils/observe-stream-body.js';
import { isStreamTimeoutError } from './utils/stream-timeout.js';
import { mergeResponseHeaders } from './utils/response-headers.js';

import type {
  AuthContext,
  AuthStrategy,
  DocsOptions,
  EndpointContext,
  EndpointMetadata,
  ErrorEnvelope,
  HttpMethod,
  OpenApiOptions,
  ServeContextFactory,
  ServeEndpoint,
  ServeHandler,
  ServeLifecycleHooks,
  ServeMiddleware,
  ServeRequest,
  ServeResponse,
  TenantConfig,
  TenantConfigOverride,
  MaybePromise,
  ServeSchema,
  ServeStreamInfo,
} from './types.js';
import { resolveTenantMode, warnTenantMisconfiguration } from './tenant.js';
import { applySemanticTenantRuntime } from './semantic/utils/tenant-runtime.js';
import { generateRequestId, validateCorrelationId } from './utils.js';
import { withNoStoreErrorHeaders } from './utils/error-headers.js';
import { buildOpenApiDocument } from './openapi.js';
import { buildDocsHtml } from './docs-ui.js';
import { ServeQueryLogger } from './query-logger.js';
import { ServeHttpError } from './errors.js';
import { checkClientSchema } from './utils/client-schema-precondition.js';
import { attachQueryCostReporter } from './semantic/datasets/utils/query-cost-reporter.js';
import { clientResponse } from './semantic/datasets/utils/client-response-meta.js';
import {
  checkRoleAuthorization,
  checkScopeAuthorization,
  AuthError,
} from './auth.js';
import { type ResolvedCorsConfig, handleCorsRequest } from './cors.js';
import { resolveLocalAuthRequirement } from './auth-requirement.js';
import { coerceQueryInput } from './query-coercion.js';

const safeInvokeHook = async <T>(
  name: string,
  hook: ((event: T) => MaybePromise<void>) | undefined,
  payload: T,
) => {
  if (!hook) return;
  try {
    await hook(payload);
  } catch (error) {
    console.error(`[hypequery/serve] ${name} hook failed`, error);
  }
};

const createErrorResponse = (
  status: number,
  type: ErrorEnvelope['error']['type'],
  message: string,
  details?: Record<string, unknown>,
  headers?: Record<string, string>,
): ServeResponse<ErrorEnvelope> => ({
  status,
  // An error answers one request; a shared cache must never replay it to
  // another caller. Matches the errors-v1 HTTP fixtures shared with Python.
  headers: withNoStoreErrorHeaders(headers),
  body: { error: { type, message, ...(details ? { details } : {}) } },
});

/**
 * True when {@link buildContextInput} sourced the input from the query string
 * rather than a body. Query values are always strings, so they need coercing
 * against the schema before validation; JSON bodies already carry types.
 */
const inputCameFromQuery = (request: ServeRequest) =>
  (request.body === undefined || request.body === null) &&
  Boolean(request.query && Object.keys(request.query).length > 0);

const buildContextInput = (request: ServeRequest) => {
  if (request.body !== undefined && request.body !== null) {
    return request.body;
  }
  if (request.query && Object.keys(request.query).length > 0) {
    return request.query;
  }
  return undefined;
};

const resolveTenantConfig = <TAuth extends AuthContext>(
  globalConfig: TenantConfig<TAuth> | undefined,
  override: TenantConfigOverride<TAuth> | undefined,
): TenantConfig<TAuth> | undefined => {
  if (!globalConfig && !override) {
    return undefined;
  }

  if (!override) {
    return globalConfig;
  }

  const merged = { ...(globalConfig ?? {}), ...(override ?? {}) } as TenantConfig<TAuth>;

  if (!merged.extract) {
    throw new ServeHttpError(
      500,
      'INTERNAL_SERVER_ERROR',
      '[hypequery/serve] Tenant override requires an extract function when no global tenant config is set. ' +
      'If you are using tenantOptional(), define a global tenant config with extract or pass extract in the per-query override.',
    );
  }

  return merged;
};

const runMiddlewares = async <
  TContext extends Record<string, unknown>,
  TAuth extends AuthContext,
  TResult,
>(
  middlewares: ServeMiddleware<any, TResult, TContext, TAuth>[],
  ctx: EndpointContext<any, TContext, TAuth>,
  handler: () => Promise<TResult>,
) => {
  let current = handler;
  for (let i = middlewares.length - 1; i >= 0; i -= 1) {
    const middleware = middlewares[i];
    const next = current;
    current = () => middleware(ctx, next);
  }
  return current();
};

const authenticateRequest = async <TAuth extends AuthContext>(
  strategies: AuthStrategy<TAuth>[],
  request: ServeRequest,
  metadata: EndpointMetadata,
) => {
  let missingError: AuthError | undefined;
  let invalidError: AuthError | undefined;

  for (const strategy of strategies) {
    try {
      const result = await strategy({ request, endpoint: metadata });
      if (result) {
        return { auth: result as TAuth };
      }
    } catch (error) {
      if (error instanceof AuthError) {
        if (error.reason === 'INVALID') {
          invalidError = invalidError ?? error;
        } else {
          missingError = missingError ?? error;
        }
        continue;
      }
      throw error;
    }
  }

  return { auth: null, error: invalidError ?? missingError };
};

const gatherAuthStrategies = <TAuth extends AuthContext>(
  endpointStrategy: AuthStrategy<TAuth> | null,
  globalStrategies: AuthStrategy<TAuth>[],
) => {
  const combined = [] as AuthStrategy<TAuth>[];
  if (endpointStrategy) combined.push(endpointStrategy);
  combined.push(...globalStrategies);
  return combined;
};

const computeRequiresAuth = <TAuth extends AuthContext>(
  metadata: EndpointMetadata,
  endpointStrategy: AuthStrategy<TAuth> | null,
  globalStrategies: AuthStrategy<TAuth>[],
  endpoint: ServeEndpoint<any, any, any, TAuth>,
) => {
  return resolveLocalAuthRequirement({
    auth: endpointStrategy,
    requiresAuth: metadata.requiresAuth,
    requiredRoles: endpoint.requiredRoles,
    requiredScopes: endpoint.requiredScopes,
  }) ?? globalStrategies.length > 0;
};

/**
 * Fields the pipeline derives from the authenticated principal. Caller-supplied
 * context is rejected rather than merged when it names one, so an in-process
 * caller cannot shadow the principal that role, scope, and tenant checks ran against.
 */
const RESERVED_CONTEXT_KEYS = ['auth', 'tenantId'] as const;

const checkAuthorization = <TAuth extends AuthContext>(
  auth: TAuth | null,
  requiredRoles?: string[],
  requiredScopes?: string[],
): { ok: true } | { ok: false; reason: 'MISSING_ROLE' | 'MISSING_SCOPE'; required: string[]; actual: string[] } => {
  // Check roles first
  if (requiredRoles && requiredRoles.length > 0) {
    const roleResult = checkRoleAuthorization(auth, requiredRoles);
    if (!roleResult.ok) {
      const userRoles = auth?.roles ?? [];
      return { ok: false, reason: roleResult.reason, required: roleResult.missing, actual: userRoles };
    }
  }

  // Check scopes
  if (requiredScopes && requiredScopes.length > 0) {
    const scopeResult = checkScopeAuthorization(auth, requiredScopes);
    if (!scopeResult.ok) {
      const userScopes = auth?.scopes ?? [];
      return { ok: false, reason: scopeResult.reason, required: scopeResult.missing, actual: userScopes };
    }
  }

  return { ok: true };
};

const validateInput = (schema: ServeSchema | undefined, payload: unknown) => {
  if (!schema) {
    return { success: true as const, data: payload };
  }
  const result = schema.safeParse(payload);
  return result.success
    ? { success: true as const, data: result.data }
    : { success: false as const, error: result.error };
};

const cloneContext = <TContext extends Record<string, unknown>>(ctx: TContext | null | undefined) =>
  (ctx ? { ...ctx } : ({} as TContext));

const resolveContext = async <
  TContext extends Record<string, unknown>,
  TAuth extends AuthContext,
>(
  factory: ServeContextFactory<TContext, TAuth> | undefined,
  request: ServeRequest,
  auth: TAuth | null,
): Promise<TContext> => {
  if (!factory) {
    return {} as TContext;
  }
  if (typeof factory === 'function') {
    const value = await factory({ request, auth });
    return cloneContext(value);
  }
  return cloneContext(factory);
};

interface RequestIdentifiers {
  /** Authoritative id: server-generated (or a trusted in-process value); never client input. */
  readonly requestId: string;
  /** Validated, non-authoritative external correlation id when the caller supplied a safe one. */
  readonly correlationId?: string;
}

/**
 * Resolve the authoritative request id and the optional external correlation id.
 *
 * The authoritative id is always server-generated unless a trusted in-process caller passes
 * one explicitly; a network-supplied `x-request-id`/`x-trace-id` is NEVER treated as
 * authoritative. Any caller-supplied value is validated and length-bounded and surfaced only
 * as a separate correlation id, so it cannot inject control characters into logs/headers or
 * spoof cross-request correlation.
 */
const resolveRequestContext = (
  request: ServeRequest,
  provided?: string,
): RequestIdentifiers => ({
  requestId: validateCorrelationId(provided) ?? generateRequestId(),
  correlationId:
    validateCorrelationId(request.headers['x-request-id']) ??
    validateCorrelationId(request.headers['x-trace-id']),
});

const withManagedTraceHeaders = (
  headers: Record<string, string> | undefined,
  requestId: string,
  correlationId?: string,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(headers ?? {}).filter(([key]) => {
      const normalized = key.toLowerCase();
      return normalized !== 'x-request-id' && normalized !== 'x-correlation-id';
    }),
  ),
  'x-request-id': requestId,
  ...(correlationId ? { 'x-correlation-id': correlationId } : {}),
});

export interface ExecuteEndpointOptions<
  TContext extends Record<string, unknown>,
  TAuth extends AuthContext,
> {
  endpoint: ServeEndpoint<any, any, TContext, TAuth>;
  request: ServeRequest;
  requestId?: string;
  authStrategies: AuthStrategy<TAuth>[];
  contextFactory?: ServeContextFactory<TContext, TAuth>;
  globalMiddlewares: ServeMiddleware<any, any, TContext, TAuth>[];
  tenantConfig?: TenantConfig<TAuth>;
  hooks?: ServeLifecycleHooks<TAuth>;
  queryLogger?: ServeQueryLogger;
  additionalContext?: Partial<TContext>;
  /**
   * Trusted in-process principal. Never populate from unverified network input.
   * `null`/`undefined` mean "no trusted principal" and fall through to the
   * configured auth strategies.
   */
  preauthenticatedAuth?: TAuth | null;
  verboseAuthErrors?: boolean;
  /**
   * When true (the default), internal error details are hidden from responses.
   * Set to false for in-process execution where the caller is trusted.
   */
  sanitizeErrors?: boolean;
}

export const executeEndpoint = async <
  TContext extends Record<string, unknown>,
  TAuth extends AuthContext,
>(
  options: ExecuteEndpointOptions<TContext, TAuth>,
): Promise<ServeResponse> => {
  const {
    endpoint,
    request,
    requestId: explicitRequestId,
    authStrategies,
    contextFactory,
    globalMiddlewares,
    tenantConfig,
    hooks = {},
    queryLogger,
    additionalContext,
    preauthenticatedAuth,
    verboseAuthErrors = false, // Default to secure mode for production safety
    sanitizeErrors = true, // Default to secure mode for HTTP requests
  } = options;

  const { requestId, correlationId } = resolveRequestContext(request, explicitRequestId);
  // Echoed alongside the authoritative x-request-id; only ever a validated caller value.
  const traceHeaders: Record<string, string> = correlationId
    ? { 'x-correlation-id': correlationId }
    : {};
  const locals: Record<string, unknown> = {};
  let cacheTtlMs: number | null | undefined = endpoint.cacheTtlMs ?? null;
  const setCacheTtl = (ttl: number | null) => {
    cacheTtlMs = ttl;
  };

  const context = {
    request,
    input: buildContextInput(request),
    auth: preauthenticatedAuth ?? null,
    metadata: endpoint.metadata,
    locals,
    setCacheTtl,
  } as EndpointContext<any, TContext, TAuth>;

  const startedAt = Date.now();
  await safeInvokeHook('onRequestStart', hooks.onRequestStart, {
    requestId,
    queryKey: endpoint.key,
    metadata: endpoint.metadata,
    request,
    auth: context.auth,
  });

  // Skip query logging if no listeners are subscribed
  if (queryLogger?.listenerCount ?? 0 > 0) {
    queryLogger?.emit({
      requestId,
      endpointKey: endpoint.key,
      path: endpoint.metadata.path ?? `/${endpoint.key}`,
      method: request.method,
      status: 'started',
      startTime: startedAt,
      input: request.body ?? request.query,
    });
  }

  try {
    const endpointAuth = (endpoint.auth as AuthStrategy<TAuth> | null) ?? null;
    const strategies = gatherAuthStrategies(endpointAuth, authStrategies ?? []);
    const requiresAuth = computeRequiresAuth(endpoint.metadata, endpointAuth, authStrategies ?? [], endpoint);
    const metadataWithAuth: EndpointMetadata = {
      ...endpoint.metadata,
      requiresAuth,
    };
    context.metadata = metadataWithAuth;

    // A null principal is treated as absent so callers that model "anonymous" as
    // null still get the configured strategies rather than a blanket rejection.
    const authResult = preauthenticatedAuth == null
      ? await authenticateRequest(strategies, request, metadataWithAuth)
      : { auth: preauthenticatedAuth };
    const authContext = authResult.auth;
    if (!authContext && requiresAuth) {
      const authErrorInfo = authResult.error
        ? {
          reason: authResult.error.reason,
          message: authResult.error.message,
          details: authResult.error.details,
        }
        : undefined;
      await safeInvokeHook('onAuthFailure', hooks.onAuthFailure, {
        requestId,
        queryKey: endpoint.key,
        metadata: metadataWithAuth,
        request,
        auth: context.auth,
        reason: authErrorInfo?.reason ?? 'MISSING',
        error: authErrorInfo,
      });
      return createErrorResponse(
        401,
        'UNAUTHORIZED',
        verboseAuthErrors ? authErrorInfo?.message ?? 'Authentication required' : 'Access denied',
        {
          reason: authErrorInfo?.reason === 'INVALID' ? 'invalid_credentials' : 'missing_credentials',
          ...(verboseAuthErrors && { strategies_attempted: strategies.length }),
          ...(verboseAuthErrors && authErrorInfo?.details ? { auth_error: authErrorInfo.details } : {}),
          endpoint: endpoint.metadata.path,
        },
        { 'x-request-id': requestId, ...traceHeaders, 'cache-control': 'no-store' }
      );
    }

    context.auth = authContext;

    // Check role/scope authorization after successful authentication
    const authzResult = checkAuthorization(authContext, endpoint.requiredRoles, endpoint.requiredScopes);
    if (!authzResult.ok) {
      const label = authzResult.reason === 'MISSING_ROLE' ? 'role' : 'scope';
      await safeInvokeHook('onAuthorizationFailure', hooks.onAuthorizationFailure, {
        requestId,
        queryKey: endpoint.key,
        metadata: metadataWithAuth,
        request,
        auth: authContext,
        reason: authzResult.reason,
        required: authzResult.required,
        actual: authzResult.actual,
      });
      return createErrorResponse(
        403,
        'FORBIDDEN',
        verboseAuthErrors
          ? `Missing required ${label}: ${authzResult.required.join(', ')}`
          : 'Insufficient permissions',
        {
          reason: authzResult.reason.toLowerCase(),
          ...(verboseAuthErrors && {
            required: authzResult.required,
            actual: authzResult.actual,
          }),
          endpoint: endpoint.metadata.path,
        },
        { 'x-request-id': requestId, ...traceHeaders, 'cache-control': 'no-store' }
      );
    }
    if (additionalContext) {
      const reserved = RESERVED_CONTEXT_KEYS.filter(key => key in additionalContext);
      if (reserved.length > 0) {
        return createErrorResponse(400, 'VALIDATION_ERROR', 'Caller-supplied context may not set reserved fields', {
          reason: 'reserved_context_keys',
          reserved,
          endpoint: endpoint.metadata.path,
        }, { 'x-request-id': requestId, ...traceHeaders, 'cache-control': 'no-store' });
      }
    }

    const resolvedContext = await resolveContext(contextFactory, request, authContext);
    Object.assign(context, resolvedContext, additionalContext);
    // The pipeline owns the authenticated principal: neither the context factory
    // nor caller-supplied context may replace it after authorization ran.
    context.auth = authContext;
    if (hooks.onQueryCost) {
      attachQueryCostReporter(context, cost => {
        void safeInvokeHook('onQueryCost', hooks.onQueryCost, {
          requestId,
          queryKey: endpoint.key,
          metadata: metadataWithAuth,
          request,
          auth: authContext,
          cost,
        });
      });
    }

    const activeTenantConfig = endpoint.tenantIndependent
      ? undefined
      : resolveTenantConfig(tenantConfig, endpoint.tenant);
    if (activeTenantConfig) {
      const tenantRequired = activeTenantConfig.required !== false;
      const tenantId = authContext ? activeTenantConfig.extract(authContext) : null;

      if (!tenantId && tenantRequired) {
        const errorMessage =
          activeTenantConfig.errorMessage ??
          'Tenant context is required but could not be determined from authentication';

        await safeInvokeHook('onError', hooks.onError, {
          requestId,
          queryKey: endpoint.key,
          metadata: metadataWithAuth,
          request,
          auth: context.auth,
          durationMs: Date.now() - startedAt,
          error: new Error(errorMessage),
        });

        return createErrorResponse(403, 'FORBIDDEN', errorMessage, {
          reason: 'missing_tenant_context',
          tenant_required: true,
        }, { 'x-request-id': requestId, ...traceHeaders, 'cache-control': 'no-store' });
      }

      if (tenantId) {
        context.tenantId = tenantId;
        const mode = resolveTenantMode(activeTenantConfig);
        const column = activeTenantConfig.column;
        applySemanticTenantRuntime(context as Record<string, unknown> & { tenantId?: string }, {
          queryKey: endpoint.key,
          metadata: metadataWithAuth,
          tenantId,
          mode,
          column,
        });
      } else if (!tenantRequired) {
        warnTenantMisconfiguration({
          queryKey: endpoint.key,
          hasTenantConfig: true,
          hasTenantId: false,
          mode: resolveTenantMode(activeTenantConfig),
        });
      }
    }

    // Before input validation: a stale client must learn its schema changed,
    // not that a field it was generated with no longer validates.
    const clientSchema = checkClientSchema(endpoint.clientEndpoint, request.headers, context.input);
    if (clientSchema.kind === 'refused') {
      return createErrorResponse(
        clientSchema.status,
        clientSchema.error.type,
        clientSchema.error.message,
        clientSchema.error.details,
        { 'x-request-id': requestId, ...traceHeaders, 'cache-control': 'no-store' },
      );
    }
    if (clientSchema.kind === 'pinned') {
      context.input = clientSchema.input;
    } else if (inputCameFromQuery(request)) {
      context.input = coerceQueryInput(endpoint.inputSchema, context.input);
    }

    const validationResult = validateInput(endpoint.inputSchema, context.input);
    if (!validationResult.success) {
      await safeInvokeHook('onError', hooks.onError, {
        requestId,
        queryKey: endpoint.key,
        metadata: metadataWithAuth,
        request,
        auth: context.auth,
        durationMs: Date.now() - startedAt,
        error: validationResult.error,
      });
      return createErrorResponse(400, 'VALIDATION_ERROR', 'Request validation failed', {
        issues: validationResult.error.issues,
      }, { 'x-request-id': requestId, ...traceHeaders });
    }
    context.input = validationResult.data;

    const pipeline = [
      ...(globalMiddlewares ?? []),
      ...(endpoint.middlewares as ServeMiddleware<any, any, TContext, TAuth>[]),
    ];

    const handled = await runMiddlewares(pipeline, context, () => endpoint.handler(context));
    const streamed = isServeStreamBody(handled);
    // A streamed body goes out as produced; the client-contract envelope is for JSON pages.
    const result = clientSchema.kind === 'pinned' && !streamed
      ? clientResponse(handled, requestId, clientSchema.input)
      : handled;
    const headers = withManagedTraceHeaders(endpoint.defaultHeaders, requestId, correlationId);
    // Authenticated and tenant-aware responses must never be shared by an
    // intermediary cache. Endpoint TTLs only opt public, tenant-independent
    // responses into shared caching. A stream is one query's live result.
    if (streamed || requiresAuth || authContext || activeTenantConfig) {
      headers['cache-control'] = 'no-store';
    } else if (typeof cacheTtlMs === 'number') {
      headers['cache-control'] = cacheTtlMs > 0 ? `public, max-age=${Math.floor(cacheTtlMs / 1000)}` : 'no-store';
    }

    if (isServeStreamBody(result)) {
      // The status goes out now, but the outcome is known only once the
      // stream ends: report the end (or the failure) then, with its duration.
      const openDurationMs = Date.now() - startedAt;
      const body: ServeStreamBody = observeStreamBody(result, async ({ outcome, bytes, error }) => {
        const durationMs = Date.now() - startedAt;
        const stream: ServeStreamInfo = { outcome, bytes, openDurationMs };
        const event = {
          requestId,
          queryKey: endpoint.key,
          metadata: metadataWithAuth,
          request,
          auth: context.auth,
          durationMs,
          stream,
        };
        const failed = outcome === 'failed';
        // Logged first, synchronously: the stream does not wait for the hooks.
        if (queryLogger?.listenerCount ?? 0 > 0) {
          queryLogger?.emit({
            requestId,
            endpointKey: endpoint.key,
            path: endpoint.metadata.path ?? `/${endpoint.key}`,
            method: request.method,
            status: failed ? 'error' : 'completed',
            startTime: startedAt,
            endTime: startedAt + durationMs,
            durationMs,
            input: context.input,
            // The status the client received: the stream's 200, or the 504 the
            // adapter sent before a stream that opened too late was cancelled.
            responseStatus: isStreamTimeoutError(error) && error.kind === 'request' ? 504 : 200,
            ...(failed
              ? { error: error instanceof Error ? error : new Error(String(error)) }
              : { result: body }),
            stream,
          });
        }
        if (failed) {
          await safeInvokeHook('onError', hooks.onError, { ...event, error });
        } else {
          await safeInvokeHook('onRequestEnd', hooks.onRequestEnd, { ...event, result: body });
        }
      });
      return { status: 200, headers, body } satisfies ServeResponse;
    }

    const durationMs = Date.now() - startedAt;
    await safeInvokeHook('onRequestEnd', hooks.onRequestEnd, {
      requestId,
      queryKey: endpoint.key,
      metadata: metadataWithAuth,
      request,
      auth: context.auth,
      durationMs,
      result,
    });

    // Skip query logging if no listeners are subscribed
    if (queryLogger?.listenerCount ?? 0 > 0) {
      queryLogger?.emit({
        requestId,
        endpointKey: endpoint.key,
        path: endpoint.metadata.path ?? `/${endpoint.key}`,
        method: request.method,
        status: 'completed',
        startTime: startedAt,
        endTime: startedAt + durationMs,
        durationMs,
        input: context.input,
        responseStatus: 200,
        result,
      });
    }

    return {
      status: 200,
      headers,
      body: result,
    } satisfies ServeResponse;
  } catch (error) {
    const errorDurationMs = Date.now() - startedAt;
    await safeInvokeHook('onError', hooks.onError, {
      requestId,
      queryKey: endpoint.key,
      metadata: context.metadata,
      request,
      auth: context.auth,
      durationMs: errorDurationMs,
      error,
    });

    // Skip query logging if no listeners are subscribed
    if (queryLogger?.listenerCount ?? 0 > 0) {
      queryLogger?.emit({
        requestId,
        endpointKey: endpoint.key,
        path: endpoint.metadata.path ?? `/${endpoint.key}`,
        method: request.method,
        status: 'error',
        startTime: startedAt,
        endTime: startedAt + errorDurationMs,
        durationMs: errorDurationMs,
        input: context.input,
        responseStatus: isDatabaseUnreachable(error) ? 503 : 500,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }

    // Structured errors thrown by middleware (rate limiter, custom middleware, etc.)
    if (
      error &&
      typeof error === 'object' &&
      'status' in error &&
      'payload' in error
    ) {
      const structured = error as {
        status: number;
        payload: { type: string; message: string };
        headers?: Record<string, string>;
      };
      const response = createErrorResponse(
        structured.status,
        structured.payload.type as ErrorEnvelope['error']['type'],
        structured.payload.message,
        undefined,
        withManagedTraceHeaders(structured.headers, requestId, correlationId),
      );
      return response;
    }

    const unreachable = isDatabaseUnreachable(error);
    // When sanitizeErrors is enabled (default for HTTP), hide internal error
    // details to prevent leaking stack traces, paths, or SQL to clients.
    // The raw error is still available in the onError hook above.
    const errorMessage = sanitizeErrors
      ? (unreachable ? 'The database could not be reached.' : 'An unexpected error occurred')
      : (error instanceof Error ? error.message : String(error));

    return createErrorResponse(
      unreachable ? 503 : 500,
      unreachable ? 'DATABASE_UNREACHABLE' : 'INTERNAL_SERVER_ERROR',
      errorMessage,
      undefined,
      { 'x-request-id': requestId, ...traceHeaders },
    );
  }
};

interface HandlerOptions<
  TContext extends Record<string, unknown>,
  TAuth extends AuthContext,
> {
  router: import('./router.js').ServeRouter;
  globalMiddlewares: ServeMiddleware<any, any, TContext, TAuth>[];
  authStrategies: AuthStrategy<TAuth>[];
  tenantConfig?: TenantConfig<TAuth>;
  contextFactory?: ServeContextFactory<TContext, TAuth>;
  hooks?: ServeLifecycleHooks<TAuth>;
  queryLogger?: ServeQueryLogger;
  verboseAuthErrors?: boolean;
  corsConfig?: ResolvedCorsConfig | null;
}

export const createServeHandler = <
  TContext extends Record<string, unknown>,
  TAuth extends AuthContext,
>({
  router,
  globalMiddlewares,
  authStrategies,
  tenantConfig,
  contextFactory,
  hooks,
  queryLogger,
  verboseAuthErrors = false,
  corsConfig,
}: HandlerOptions<TContext, TAuth>): ServeHandler => {
  return async (request) => {
    const { requestId, correlationId } = resolveRequestContext(request);
    const traceHeaders: Record<string, string> = correlationId
      ? { 'x-correlation-id': correlationId }
      : {};
    // Handle CORS preflight and compute headers for actual requests
    const { preflightResponse, corsHeaders } = handleCorsRequest(corsConfig ?? null, request);
    if (preflightResponse) {
      preflightResponse.headers = withManagedTraceHeaders(
        preflightResponse.headers,
        requestId,
        correlationId,
      );
      return preflightResponse;
    }

    const endpoint = router.match(request.method as HttpMethod, request.path);
    if (!endpoint) {
      const response = createErrorResponse(
        404,
        'NOT_FOUND',
        `No endpoint registered for ${request.method} ${request.path}`,
        undefined,
        { 'x-request-id': requestId, ...traceHeaders },
      );
      response.headers = mergeResponseHeaders(response.headers, corsHeaders);
      return response;
    }

    const response = await executeEndpoint<TContext, TAuth>({
      endpoint,
      request,
      requestId,
      authStrategies,
      contextFactory,
      globalMiddlewares,
      tenantConfig,
      hooks,
      queryLogger,
      verboseAuthErrors,
    });

    // Inject CORS headers into every response
    if (Object.keys(corsHeaders).length > 0) {
      response.headers = mergeResponseHeaders(response.headers, corsHeaders);
    }

    return response;
  };
};

export const createOpenApiEndpoint = (
  path: string,
  getEndpoints: () => ServeEndpoint<any, any, any, any>[],
  options?: OpenApiOptions,
) => {
  let cachedDocument: unknown = null;
  return {
    key: '__hypequery_openapi__',
    tenantIndependent: true,
    method: 'GET',
    inputSchema: undefined,
    outputSchema: z.any(),
    handler: async () => {
      if (!cachedDocument) {
        cachedDocument = buildOpenApiDocument(getEndpoints(), options);
      }
      return cachedDocument;
    },
    query: undefined,
    middlewares: [],
    auth: null,
    metadata: {
      path,
      method: 'GET',
      name: 'OpenAPI schema',
      summary: 'OpenAPI schema',
      description: 'Generated OpenAPI specification for the registered endpoints',
      tags: ['docs'],
      requiresAuth: false,
      deprecated: false,
      visibility: 'internal',
    },
    cacheTtlMs: null,
  } satisfies ServeEndpoint<any, any, Record<string, unknown>, AuthContext>;
};

export const createDocsEndpoint = (
  path: string,
  openapiPath: string,
  options?: DocsOptions,
) => ({
  key: '__hypequery_docs__',
    tenantIndependent: true,
  method: 'GET',
  inputSchema: undefined,
  outputSchema: z.string(),
  handler: async () => buildDocsHtml(openapiPath, options),
  query: undefined,
  middlewares: [],
  auth: null,
  metadata: {
    path,
    method: 'GET',
    name: 'Docs',
    summary: 'API documentation',
    description: 'Auto-generated documentation for your hypequery endpoints',
    tags: ['docs'],
    requiresAuth: false,
    deprecated: false,
    visibility: 'internal',
  },
  cacheTtlMs: null,
  defaultHeaders: {
    'content-type': 'text/html; charset=utf-8',
  },
}) satisfies ServeEndpoint<any, any, Record<string, unknown>, AuthContext>;
