/**
 * One record per decrypt of a stored ClickHouse credential (decision 0021):
 * whose secret, for which request and why, never the value. With CloudTrail's
 * `Scope` on the KMS call, this is what bounds who was reached after an
 * incident.
 */
export interface SecretUseEvent {
  readonly event: "executor_secret_decrypted";
  readonly requestId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly secretId: string;
  readonly reason: "connection-query" | "invocation";
}

export const consoleSecretAudit = (event: SecretUseEvent) => console.info(JSON.stringify(event));
