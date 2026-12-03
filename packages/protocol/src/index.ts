export {
  DEFAULT_CANONICAL_VALUE_LIMITS,
  ProtocolValueError,
  decodeCanonicalValue,
  encodeCanonicalValue,
  encodeCanonicalValueToString,
  hashCanonicalValue,
  validateCanonicalValue,
} from './values/index.js';

export type {
  ArrayTaggedValue,
  BytesTaggedValue,
  CanonicalValue,
  CanonicalValueLimits,
  CanonicalValueOptions,
  DateTaggedValue,
  DatetimeTaggedValue,
  DecimalTaggedValue,
  EnumTaggedValue,
  IntegerTaggedValue,
  MapTaggedValue,
  ProtocolValueErrorCode,
  TaggedValue,
  TupleTaggedValue,
  UuidTaggedValue,
} from './values/index.js';

export {
  PROTOCOL_IDENTIFIER_LIMITS,
  ProtocolIdentifierError,
  isProtocolIdentifier,
  isProtocolQualifiedIdentifier,
  joinProtocolQualifiedIdentifier,
  parseProtocolIdentifier,
  parseProtocolQualifiedIdentifier,
  splitProtocolQualifiedIdentifier,
} from './identifiers/index.js';

export {
  PROTOCOL_CACHE_KEY_LIMITS,
  ProtocolCacheKeyError,
  deriveProtocolCacheKey,
  deriveProtocolCacheNamespaceToken,
} from './cache-keys/index.js';

export {
  ProtocolCachePreimageError,
  buildProtocolCachePreimage,
  deriveProtocolTenantFingerprint,
} from './cache-preimages/index.js';

export {
  DEFAULT_PROTOCOL_EXPRESSION_LIMITS,
  PROTOCOL_NULL_CHECK_OPERATORS,
  PROTOCOL_CALCULATION_KINDS,
  ProtocolExpressionError,
  isProtocolNullCheckOperator,
  isProtocolRelativeDateRange,
  parseProtocolRelativeDateRange,
  validateProtocolExpression,
  validateProtocolSemanticQuery,
} from './expressions/index.js';

export {
  DEFAULT_PROTOCOL_SCHEMA_LIMITS,
  DEFAULT_PROTOCOL_SCHEMA_VALUE_LIMITS,
  ProtocolSchemaError,
  ProtocolSchemaValueError,
  applyProtocolSchemaValue,
  createProtocolSchemaValueParser,
  resolveProtocolSchemaValueLimits,
  validateProtocolSchema,
} from './schemas/index.js';

export type {
  ProtocolSchema,
  ProtocolSchemaErrorCode,
  ProtocolSchemaLimits,
  ProtocolSchemaOptions,
  ProtocolSchemaValueLimits,
  ProtocolSchemaValueOptions,
  ProtocolSchemaValueParser,
} from './schemas/index.js';

export type {
  ProtocolAggregation,
  ProtocolBinaryOperator,
  ProtocolComparisonOperator,
  ProtocolDatasetQuery,
  ProtocolExpression,
  ProtocolExpressionErrorCode,
  ProtocolExpressionExtension,
  ProtocolExpressionLimits,
  ProtocolExpressionOptions,
  ProtocolFunctionName,
  ProtocolMetricQuery,
  ProtocolNullCheckOperator,
  ProtocolHavingComparisonOperator,
  ProtocolHavingCondition,
  ProtocolOrderBy,
  ProtocolSemanticQuery,
  ProtocolQueryTimeGrain,
  ProtocolRelativeDateRange,
  ProtocolRelativeDateUnit,
  ProtocolTimeGrain,
  ProtocolValueComparisonOperator,
  ProtocolCalculationColumn,
  ProtocolCalculationInterval,
  ProtocolCalculationKind,
  ProtocolCompareCalculation,
  ProtocolFilterCalculation,
  ProtocolFormulaArgument,
  ProtocolFormulaNode,
  ProtocolFormulaOperator,
  ProtocolLimitBy,
  ProtocolOtherBucket,
  ProtocolQueryCalculation,
  ProtocolRankCalculation,
  ProtocolShareCalculation,
  ProtocolTotalCalculation,
  ProtocolNestedCalculation,
  ProtocolNestedAggregation,
  ProtocolShiftCalculation,
  ProtocolWindowCalculation,
} from './expressions/index.js';

export {
  PROTOCOL_EVENT_OPERATION_LIMITS,
  PROTOCOL_FUNNEL_COLUMNS,
  PROTOCOL_RETENTION_COLUMNS,
  isProtocolEventOperationKind,
  isProtocolPredicate,
  parseProtocolEventWindow,
  validateProtocolEventOperation,
} from './event-operations/index.js';

export type {
  ProtocolEventCohortGrain,
  ProtocolEventOperation,
  ProtocolEventOperationKind,
  ProtocolEventWindow,
  ProtocolEventWindowUnit,
  ProtocolFunnelOperation,
  ProtocolFunnelStep,
  ProtocolRetentionCondition,
  ProtocolRetentionOperation,
} from './event-operations/index.js';

export type {
  DeriveProtocolCacheKeyOptions,
  ProtocolCacheKeyErrorCode,
  ProtocolCacheKeyNamespace,
} from './cache-keys/index.js';

export type {
  BuildProtocolCachePreimageOptions,
  ProtocolCachePreimageErrorCode,
  ProtocolCacheTenantScope,
} from './cache-preimages/index.js';

export type {
  ProtocolIdentifier,
  ProtocolIdentifierErrorCode,
  ProtocolQualifiedIdentifier,
} from './identifiers/index.js';

export {
  DEFAULT_PROTOCOL_QUERY_IMPLEMENTATION_LIMITS,
  ProtocolQueryImplementationError,
  validateProtocolQueryImplementation,
  validateProtocolSqlExpression,
} from './query-implementations/index.js';

export {
  DEFAULT_PROTOCOL_QUERY_EVENT_LIMITS,
  ProtocolQueryDiagnosticsError,
  ProtocolQueryEventError,
  validateProtocolQueryDiagnostics,
  validateProtocolQueryEvent,
} from './events/index.js';

export type {
  ProtocolQueryDiagnostics,
  ProtocolQueryDiagnosticsErrorCode,
  ProtocolQueryErrorCategory,
  ProtocolQueryEvent,
  ProtocolQueryEventErrorCode,
  ProtocolQueryEventLimits,
  ProtocolQueryEventOptions,
  ProtocolQueryEventOutcome,
  ProtocolQueryEventTarget,
  ProtocolQueryOperation,
  ProtocolQueryTerminalReason,
} from './events/index.js';

export {
  DEFAULT_PROTOCOL_SEMANTIC_INVOCATION_LIMITS,
  ProtocolSemanticInvocationError,
  validateProtocolSemanticInvocation,
  validateProtocolSemanticInvocationFailure,
  validateProtocolSemanticInvocationResult,
  validateProtocolSemanticInvocationV2,
  semanticInvocation2Features,
  semanticInvocationVersion,
  toSemanticInvocation,
} from './invocations/index.js';

export type {
  ProtocolSemanticInvocation,
  ProtocolSemanticInvocationV2,
  ProtocolSemanticInvocationBudget,
  ProtocolSemanticInvocationErrorCode,
  ProtocolSemanticInvocationFailure,
  ProtocolSemanticInvocationFailureCategory,
  ProtocolSemanticInvocationLimits,
  ProtocolSemanticInvocationMeta,
  ProtocolSemanticInvocationOperation,
  ProtocolSemanticInvocationOptions,
  ProtocolSemanticInvocationPagination,
  ProtocolSemanticInvocationResult,
  ProtocolSemanticInvocationRow,
  ProtocolSemanticInvocationTarget,
  ProtocolSemanticInvocationValue,
  ProtocolSemanticInvocation2Feature,
  ProtocolSemanticInvocationEnvelope,
} from './invocations/index.js';

export {
  DEFAULT_PROTOCOL_DEPLOYMENT_BUNDLE_LIMITS,
  PROTOCOL_DEPLOYMENT_BUNDLE_IDENTITY_DOMAIN,
  ProtocolDeploymentBundleError,
  encodeProtocolDeploymentBundleManifest,
  encodeProtocolDeploymentBundleManifestToString,
  hashProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentBundleManifest,
  validateProtocolDeploymentBundleManifest,
} from './bundles/index.js';

export {
  DEFAULT_PROTOCOL_BUSINESS_CONTEXT_LIMITS,
  PROTOCOL_BUSINESS_CONTEXT_IDENTITY_DOMAIN,
  ProtocolBusinessContextError,
  encodeProtocolBusinessContext,
  encodeProtocolBusinessContextToString,
  hashProtocolBusinessContext,
  isEmptyProtocolBusinessContext,
  prepareProtocolBusinessContext,
  validateProtocolBusinessContext,
} from './business-context/index.js';

export type {
  PreparedProtocolBusinessContext,
  ProtocolBusinessContext,
  ProtocolBusinessContextErrorCode,
  ProtocolBusinessContextGlossaryTerm,
  ProtocolBusinessContextKpi,
  ProtocolBusinessContextLimits,
  ProtocolBusinessContextOptions,
} from './business-context/index.js';

export {
  DEFAULT_PROTOCOL_DEPLOYMENT_RELEASE_LIMITS,
  PROTOCOL_DEPLOYMENT_RELEASE_IDENTITY_DOMAIN,
  ProtocolDeploymentReleaseError,
  encodeProtocolDeploymentReleaseEnvelope,
  encodeProtocolDeploymentReleaseEnvelopeToString,
  hashProtocolDeploymentReleaseEnvelope,
  prepareProtocolDeploymentReleaseEnvelope,
  validateProtocolDeploymentReleaseEnvelope,
  validateProtocolDeploymentReleaseTarget,
} from './releases/index.js';

export type {
  PreparedProtocolDeploymentReleaseEnvelope,
  ProtocolDeploymentReleaseEnvelope,
  ProtocolDeploymentReleaseErrorCode,
  ProtocolDeploymentReleaseLimits,
  ProtocolDeploymentReleaseOptions,
  ProtocolDeploymentReleaseTarget,
} from './releases/index.js';

export type {
  PreparedProtocolDeploymentBundleManifest,
  ProtocolDeploymentBundleArtifact,
  ProtocolDeploymentBundleBusinessContext,
  ProtocolDeploymentBundleDeployment,
  ProtocolDeploymentBundleErrorCode,
  ProtocolDeploymentBundleFile,
  ProtocolDeploymentBundleLimits,
  ProtocolDeploymentBundleManifest,
  ProtocolDeploymentBundleOptions,
} from './bundles/index.js';

export {
  DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS,
  PROTOCOL_DEPLOYMENT_IDENTITY_DOMAIN,
  PROTOCOL_DEPLOYMENT_V3_IDENTITY_DOMAIN,
  ProtocolDeploymentError,
  checkProtocolDatasetContract,
  checkProtocolDeploymentContract,
  checkProtocolDeploymentContractV3,
  encodeProtocolDeploymentContract,
  encodeProtocolDeploymentContractToString,
  hashProtocolDeploymentContract,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentContractAnyVersion,
  prepareProtocolDeploymentContractV3,
  validateProtocolDatasetContract,
  validateProtocolDeploymentContract,
  validateProtocolDeploymentContractAnyVersion,
  validateProtocolDeploymentContractAtLowestVersion,
  validateProtocolDeploymentContractV3,
  // RFC 0030: version-neutral readers and the contract 3 feature registry.
  PROTOCOL_CONTRACT_3_FEATURES,
  datasetAllowedFilters,
  datasetContract3Features,
  datasetGrains,
  datasetSegments,
  datasetTimeAxes,
  withDatasetAllowedFilters,
  // RFC 0015: what a dataset offers as `<relationship>.<measure>`.
  datasetRelationshipMeasures,
  relationshipMeasureRefusal,
} from './deployments/index.js';

export {
  DEFAULT_PROTOCOL_DEPLOYMENT_TARGET_ACCEPTS,
  PROTOCOL_CONTRACT_3_FEATURE_LABELS,
  checkProtocolDeploymentTargetAcceptance,
  deploymentContract3Features,
  validateProtocolDeploymentTargetAccepts,
} from './deployment-targets/index.js';

export type {
  ProtocolDatasetContract3Features,
  ProtocolDeploymentTargetAccepts,
  ProtocolDeploymentTargetAcceptanceInput,
  ProtocolDeploymentTargetRefusal,
} from './deployment-targets/index.js';

export type {
  ProtocolDatasetDerivedMeasure,
  ProtocolDeploymentDataset,
  ProtocolDeploymentMeasure,
  PreparedProtocolDeploymentContract,
  PreparedProtocolDeploymentContractAnyVersion,
  PreparedProtocolDeploymentContractV3,
  ProtocolAccessPolicy,
  ProtocolDatasetContract,
  ProtocolRowResolution,
  ProtocolDatasetEvents,
  ProtocolDatasetSource,
  ProtocolSqlSource,
  ProtocolSqlSourceColumn,
  ProtocolDatasetDefaults,
  ProtocolDatasetDimension,
  ProtocolDatasetFieldSource,
  ProtocolDatasetFieldType,
  ProtocolDatasetFilter,
  ProtocolDatasetFreshness,
  ProtocolDatasetLimits,
  ProtocolDatasetMeasure,
  ProtocolDatasetMetric,
  ProtocolDatasetRelationship,
  ProtocolDatasetTenantPolicy,
  ProtocolSemanticMetadata,
  ProtocolSemanticSensitivity,
  ProtocolDeploymentContract,
  ProtocolDeploymentContractV3,
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolDeploymentDatasetV3,
  ProtocolDeploymentMeasureV3,
  ProtocolDatasetDerivedMeasureV3,
  ProtocolDatasetMeasureV3,
  ProtocolDatasetSegment,
  ProtocolDatasetShiftMeasure,
  ProtocolDatasetNestedMeasure,
  ProtocolDatasetTotalMeasure,
  ProtocolNestedMeasureReduction,
  ProtocolDatasetWindowMeasure,
  ProtocolTimeInterval,
  ProtocolDeploymentCheckResult,
  ProtocolDeploymentErrorCode,
  ProtocolDeploymentValidationError,
  ProtocolDeploymentLimits,
  ProtocolDeploymentOptions,
  ProtocolEndpointPolicy,
  ProtocolEndpointTenantPolicy,
  ProtocolMetricDerivation,
  ProtocolMetricInput,
  ProtocolAnyVersionDataset,
  ProtocolContract3Feature,
  ProtocolRelationshipMeasure,
} from './deployments/index.js';

export type {
  ProtocolQueryImplementation,
  ProtocolQueryImplementationErrorCode,
  ProtocolQueryImplementationLimits,
  ProtocolQueryImplementationOptions,
  ProtocolSqlDialect,
  ProtocolSqlExpression,
  ProtocolSqlParameter,
  ProtocolSqlParameterSource,
  ProtocolSqlTenantPolicy,
} from './query-implementations/index.js';

export { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from './invocations/failure-messages.js';

export * from './client-contract/index.js';

export {
  PROTOCOL_FIELD_VISIBILITY_LIMITS,
  ProtocolFieldVisibilityError,
  resolveProtocolVisibleDatasetFields,
  validateProtocolFieldVisibility,
} from './visibility/index.js';

export type {
  ProtocolDatasetVisibility,
  ProtocolFieldVisibility,
  ProtocolFieldVisibilityErrorCode,
  ProtocolVisibleDatasetFields,
  ProtocolVisibleFields,
} from './visibility/index.js';

export { validateProtocolRowResolution } from './deployments/row-resolution.js';
export { validateProtocolDatasetEvents } from './deployments/events.js';
export { isProtocolSqlSource, validateProtocolSqlSource } from './deployments/sql-source.js';
export {
  PROTOCOL_SQL_SOURCE_MAX_BYTES,
  PROTOCOL_SQL_SOURCE_MAX_DEPENDENCIES,
  analyzeProtocolSqlSource,
  type ProtocolSqlSourceAnalysis,
  type ProtocolSqlSourceAnalysisOptions,
  type ProtocolSqlSourceRefusal,
} from './deployments/sql-source-analysis.js';
export {
  analyzeProtocolFieldSql,
  protocolFieldSqlQualifiers,
  type ProtocolFieldSqlAnalysis,
  type ProtocolFieldSqlAnalysisOptions,
  type ProtocolFieldSqlRefusal,
} from './sql-expressions/field-sql-analysis.js';
export {
  PROTOCOL_AGGREGATE_STATE_FUNCTIONS,
  PROTOCOL_APPROXIMATE_STATE_FUNCTIONS,
  isApproximateStateFunction,
  isProtocolAggregateStateFunction,
  type ProtocolAggregateStateFunction,
} from './deployments/aggregate-states.js';
