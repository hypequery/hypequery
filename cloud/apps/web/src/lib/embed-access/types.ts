/** Every field of its kind, including ones a later release adds (RFC 0018). */
export type EmbedVisibleFields = "*" | readonly string[];

/**
 * What a permission set exposes, in the `datasets` shape of Core's
 * `hypequery-field-visibility` record (RFC 0018), so it can be passed to the
 * data plane unchanged once the app adopts Core's field visibility. A dataset absent here is hidden.
 */
export type EmbedPermissionSetDatasets = Readonly<
  Record<string, { readonly dimensions: EmbedVisibleFields; readonly measures: EmbedVisibleFields }>
>;

/**
 * What a permission set stores: listed datasets, or `"*"` for every dataset
 * the live release publishes, with every field, including ones a later release
 * adds. Expanded to concrete datasets when a token is resolved.
 */
export type EmbedStoredPermissionDatasets = EmbedPermissionSetDatasets | "*";

export type EmbedModelTier = "standard" | "premium";

/**
 * Per end user and per tenant, within the organization's embedded chat
 * allowance. Embedded chat enforces both, in UTC days. A tenant's monthly
 * token allowance is per project, in Customer access (`embed_settings`).
 */
export type EmbedLimits = {
  readonly messagesPerUserPerDay: number;
  /** Across all of a tenant's end users. */
  readonly messagesPerTenantPerDay: number;
};
