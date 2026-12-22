/**
 * Which service this executor image runs (decision 0023 §4). The default,
 * `execute`, is the HTTP execution service. `ingest` is the upload store's
 * ingest worker: a separate ECS service with its own task role, Postgres role
 * and admin credential, which never serves HTTP.
 */
export type ExecutorRole = "execute" | "ingest";

export function executorRole(environment: NodeJS.ProcessEnv): ExecutorRole {
  const raw = environment.HYPEQUERY_EXECUTOR_ROLE?.trim();
  if (!raw || raw === "execute") return "execute";
  if (raw === "ingest") return "ingest";
  throw new Error("HYPEQUERY_EXECUTOR_ROLE is invalid: use `execute` (the default) or `ingest`.");
}
