import {
  isGcpCryptoKeyName,
  isWorkloadIdentityAudience,
} from "@hypequery-app/execution-contract/gcp-kms";
import { clickHouseNetworkPolicy } from "@hypequery-app/execution-contract/network";
import { parseEmbedSigningKeys, type EmbedSigningKeys } from "./embed-signing-keys";
import { parseGatewayExecutionLimits, type GatewayExecutionLimits } from "./gateway-limits";
import {
  CLOUD_ASSISTANT_MODELS,
  DEFAULT_ASSISTANT_MODEL,
  type CloudAssistantModel,
} from "@/lib/assistant/limits";
import {
  parseOrganizationCreators,
  type OrganizationCreators,
} from "@/ee/organization-creators/creators";
import { appLegalLinkProblems } from "@/lib/endpoints/app-listing";
import { CLOUD_REGION_PATTERN, cloudRegion, isHostedCloud } from "@/lib/entitlements/instance";
import { instancePlan } from "@/lib/entitlements/instance-plan";
import { licenseKey, licenseProblem } from "@/lib/entitlements/license";
import { mailConfigurationProblems } from "@/lib/mail/transport";
import { parseSignInConfig, type SignInConfig } from "@/lib/sign-in/config";
import { isLocalSealingConfigured, localSealingProblems } from "@/lib/secrets/local-sealing-cipher";
import type { SelfHostedPlan } from "@/lib/entitlements/plans";
import { appMcpOriginProblem } from "@/lib/endpoints/app-origin";
import { customerDomainProblems } from "@/lib/endpoints/customer-host";

type Environment = Readonly<Record<string, string | undefined>>;

export type ServerEnvironment = {
  databaseURL: string;
  authSecret: string;
  authURL: string;
  /** Empty on a self-hosted instance that doesn't send through Resend. */
  resendKey: string;
  /** Empty on a self-hosted instance without mail. */
  emailFrom: string;
  googleAuthEnabled: boolean;
  /** Every sign-in method and provider (decision 0034 §9). */
  signIn: SignInConfig;
  googleClientId?: string;
  googleClientSecret?: string;
  gatewayExecutionLimits: GatewayExecutionLimits;
  /** Optional: without it the AI data-model chat is not offered. */
  anthropicApiKey?: string;
  anthropicEnabled: boolean;
  /** Draft onboarding/change model (`ANTHROPIC_ASSISTANT_MODEL`); Opus 5.5 when unset. */
  assistantModel: CloudAssistantModel;
  /** Optional: without it embed tokens can't be minted or accepted. */
  embedSigningKeys: EmbedSigningKeys | null;
  /**
   * Optional: Redis for resumable chat streams, so a reload rejoins a reply as it
   * streams. Without it a reload shows the reply at each tool round instead.
   */
  redisUrl?: string;
  /** Runtime kill switch for the authenticated beta feedback control and API. */
  betaFeedbackEnabled: boolean;
  /**
   * `HYPEQUERY_CLOUD_REGION`: set only on our hosted deployment (decision
   * 0034). Null on a self-hosted instance.
   */
  cloudRegion: string | null;
  /** A self-hosted instance's plan, from `HYPEQUERY_EE_LICENSE_KEY`; null when hosted. */
  instancePlan: SelfHostedPlan | null;
  /**
   * `HYPEQUERY_ALLOWED_ORG_CREATORS`: the only people who may create an
   * organisation. Null when anyone may, and always in our hosted deployment.
   */
  organizationCreators: OrganizationCreators | null;
};

function value(environment: Environment, name: string) {
  return environment[name]?.trim();
}

function requireValue(environment: Environment, name: string, errors: string[]) {
  const result = value(environment, name);
  if (!result) errors.push(`${name} is required.`);
  return result ?? "";
}

function validURL(raw: string, name: string, protocols: readonly string[], errors: string[]) {
  try {
    const url = new URL(raw);
    if (!protocols.includes(url.protocol)) {
      errors.push(`${name} must use ${protocols.join(" or ")}.`);
    }
    return url;
  } catch {
    errors.push(`${name} must be a valid URL.`);
    return null;
  }
}

function validEmailFrom(raw: string) {
  const namedAddress = raw.match(/^[^<>\r\n]+<([^<>\s]+)>$/);
  const address = namedAddress?.[1] ?? raw;
  return /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(address);
}

function validateLocalCipher(environment: Environment, errors: string[]) {
  const keys = value(environment, "CLICKHOUSE_CREDENTIAL_KEYS");
  const version = value(environment, "CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION");
  if (!keys && !version) return;
  if (!keys || !version) {
    errors.push(
      "CLICKHOUSE_CREDENTIAL_KEYS and CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION must be configured together.",
    );
    return;
  }

  try {
    const parsed = JSON.parse(keys) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !Object.values(parsed).every(
        (entry) => typeof entry === "string" && Buffer.from(entry, "base64").byteLength === 32,
      )
    ) {
      errors.push("CLICKHOUSE_CREDENTIAL_KEYS must map versions to base64-encoded 32-byte keys.");
    }
  } catch {
    errors.push("CLICKHOUSE_CREDENTIAL_KEYS must be valid JSON.");
  }

  if (!Number.isSafeInteger(Number(version)) || Number(version) < 1) {
    errors.push("CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION must be a positive integer.");
  }
}

/**
 * Google Cloud KMS (decision 0027). Returns whether it is selected, i.e. whether
 * either Google key variable is set.
 */
function validateGcpKms(environment: Environment, production: boolean, errors: string[]) {
  const credentialsKey = value(environment, "GCP_KMS_CREDENTIALS_KEY");
  const webSecretsKey = value(environment, "GCP_KMS_WEB_SECRETS_KEY");
  const provider = value(environment, "GCP_WORKLOAD_IDENTITY_PROVIDER");
  if (!credentialsKey && !webSecretsKey) {
    if (provider) {
      errors.push("GCP_WORKLOAD_IDENTITY_PROVIDER is set without GCP_KMS_CREDENTIALS_KEY.");
    }
    return false;
  }
  if (!credentialsKey || !webSecretsKey) {
    errors.push("GCP_KMS_CREDENTIALS_KEY and GCP_KMS_WEB_SECRETS_KEY must be configured together.");
    return true;
  }
  for (const [name, key] of [
    ["GCP_KMS_CREDENTIALS_KEY", credentialsKey],
    ["GCP_KMS_WEB_SECRETS_KEY", webSecretsKey],
  ] as const) {
    if (!isGcpCryptoKeyName(key)) {
      errors.push(
        `${name} must be a Cloud KMS crypto key name (projects/…/locations/…/keyRings/…/cryptoKeys/…).`,
      );
    }
  }
  // The split is what keeps decision 0021: the web runtime can only encrypt
  // under the credentials key. One key for both would let it decrypt them.
  if (credentialsKey === webSecretsKey) {
    errors.push("GCP_KMS_CREDENTIALS_KEY and GCP_KMS_WEB_SECRETS_KEY must be different keys.");
  }
  if (provider && !isWorkloadIdentityAudience(provider)) {
    errors.push(
      "GCP_WORKLOAD_IDENTITY_PROVIDER must be //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>.",
    );
  }
  if (production && environment.VERCEL === "1") {
    if (!provider) {
      errors.push(
        "Vercel production with Google Cloud KMS requires GCP_WORKLOAD_IDENTITY_PROVIDER.",
      );
    }
    if (value(environment, "GOOGLE_APPLICATION_CREDENTIALS")) {
      errors.push("Vercel production must not use a Google service account key file.");
    }
  }
  // On Cloud Run (K_SERVICE is set there) the service's own account signs the
  // KMS calls through the metadata server; there is no Vercel token to exchange.
  if (production && value(environment, "K_SERVICE")) {
    if (provider) {
      errors.push(
        "Cloud Run uses its service account: leave GCP_WORKLOAD_IDENTITY_PROVIDER unset.",
      );
    }
    if (value(environment, "GOOGLE_APPLICATION_CREDENTIALS")) {
      errors.push("Cloud Run production must not use a Google service account key file.");
    }
  }
  return true;
}

export function parseServerEnvironment(environment: Environment): ServerEnvironment {
  const errors: string[] = [];
  const production = environment.NODE_ENV === "production";
  const databaseURL = requireValue(environment, "DATABASE_URL", errors);
  const authSecret =
    value(environment, "BETTER_AUTH_SECRET") ?? requireValue(environment, "AUTH_SECRET", errors);
  const authURL = requireValue(environment, "BETTER_AUTH_URL", errors);
  // Our hosted deployment sends mail through Resend and says whether Google
  // is on. A self-hosted instance may have no mail at all (decision 0034 §9).
  const hostedDeployment = isHostedCloud(environment);
  const resendKey = hostedDeployment
    ? requireValue(environment, "AUTH_RESEND_KEY", errors)
    : (value(environment, "AUTH_RESEND_KEY") ?? "");
  const emailFrom = hostedDeployment
    ? requireValue(environment, "EMAIL_FROM", errors)
    : (value(environment, "EMAIL_FROM") ?? "");
  if (hostedDeployment) requireValue(environment, "NEXT_PUBLIC_GOOGLE_AUTH_ENABLED", errors);
  errors.push(...mailConfigurationProblems(environment));
  const signIn = parseSignInConfig(environment, errors);

  if (databaseURL) {
    validURL(databaseURL, "DATABASE_URL", ["postgres:", "postgresql:"], errors);
  }
  const parsedAuthURL = authURL
    ? validURL(authURL, "BETTER_AUTH_URL", ["http:", "https:"], errors)
    : null;
  // A self-hosted instance may be tried on one machine, over http on localhost.
  const localTrial =
    !hostedDeployment &&
    parsedAuthURL !== null &&
    ["localhost", "127.0.0.1", "[::1]"].includes(parsedAuthURL.hostname);
  if (production && parsedAuthURL?.protocol !== "https:" && !localTrial) {
    errors.push("BETTER_AUTH_URL must use https in production.");
  }
  errors.push(
    ...customerDomainProblems(environment, {
      appUrl: authURL,
      hosted: hostedDeployment,
      production,
    }),
  );
  if (authSecret.length < 32) {
    errors.push("BETTER_AUTH_SECRET (or AUTH_SECRET) must be at least 32 characters.");
  }
  if (emailFrom && !validEmailFrom(emailFrom)) {
    errors.push("EMAIL_FROM must be a valid email address.");
  }

  const kmsKeyId = value(environment, "CLICKHOUSE_KMS_KEY_ID");
  const awsRegion = value(environment, "AWS_REGION");
  const gcpKms = validateGcpKms(environment, production, errors);
  if (gcpKms && kmsKeyId) {
    errors.push(
      "Configure one KMS: GCP_KMS_CREDENTIALS_KEY (Google Cloud) or CLICKHOUSE_KMS_KEY_ID (AWS), not both.",
    );
  }
  // Decision 0034 §6: a self-hosted instance may keep 0021 with a key pair
  // instead of a KMS. Our hosted deployment may not.
  errors.push(...localSealingProblems(environment));
  const localSealing = isLocalSealingConfigured(environment);
  const hosted = hostedDeployment;
  if (localSealing && (gcpKms || kmsKeyId)) {
    errors.push("Configure a KMS or HYPEQUERY_SEALING_PUBLIC_KEY, not both.");
  }
  if (localSealing && hosted) {
    errors.push(
      "HYPEQUERY_SEALING_PUBLIC_KEY is for self-hosted instances: our hosted deployment uses a KMS.",
    );
  }
  if (production && !gcpKms && (!kmsKeyId || !awsRegion) && (hosted || !localSealing)) {
    errors.push(
      hosted
        ? "Production needs a KMS: AWS_REGION and CLICKHOUSE_KMS_KEY_ID (AWS), or GCP_KMS_CREDENTIALS_KEY and GCP_KMS_WEB_SECRETS_KEY (Google Cloud)."
        : "Production needs sealing keys (HYPEQUERY_SEALING_PUBLIC_KEY and HYPEQUERY_WEB_SECRETS_KEYS) or a KMS: AWS_REGION and CLICKHOUSE_KMS_KEY_ID (AWS), or GCP_KMS_CREDENTIALS_KEY and GCP_KMS_WEB_SECRETS_KEY (Google Cloud).",
    );
  }
  // With Google KMS, AWS_REGION alone is allowed: the upload presigner
  // still signs for S3 when UPLOAD_S3_BUCKET is set.
  if (kmsKeyId ? !awsRegion : awsRegion && !gcpKms) {
    errors.push("AWS_REGION and CLICKHOUSE_KMS_KEY_ID must be configured together.");
  }
  // Static AWS keys are refused whichever KMS is used: the upload presigner
  // reads AWS credentials even with Google KMS.
  if (
    production &&
    environment.VERCEL === "1" &&
    ((kmsKeyId && !value(environment, "AWS_ROLE_ARN")) ||
      value(environment, "AWS_ACCESS_KEY_ID") ||
      value(environment, "AWS_SECRET_ACCESS_KEY"))
  ) {
    errors.push(
      "Vercel production requires AWS_ROLE_ARN and must not use long-lived AWS access keys.",
    );
  }
  // Decision 0034 §7: a malformed allowlist, or one set on our hosted
  // deployment, stops the boot instead of failing each connection test.
  try {
    clickHouseNetworkPolicy(environment);
  } catch (error) {
    errors.push((error as Error).message);
  }
  const proxyHops = value(environment, "HYPEQUERY_TRUSTED_PROXY_HOPS");
  if (proxyHops !== undefined && !/^[0-4]$/.test(proxyHops)) {
    errors.push("HYPEQUERY_TRUSTED_PROXY_HOPS must be a whole number from 0 to 4.");
  }
  // Behind Google's load balancer the last hop is the load balancer itself, so
  // without the setting every caller would share one rate-limit bucket.
  if (production && value(environment, "K_SERVICE") && !proxyHops?.match(/^[1-4]$/)) {
    errors.push(
      "Cloud Run production needs HYPEQUERY_TRUSTED_PROXY_HOPS (1 behind Google's load balancer).",
    );
  }
  if (!production && !kmsKeyId && !gcpKms && !localSealing) {
    validateLocalCipher(environment, errors);
  }
  // The app's own origin and its legal links are optional; a value
  // that is set but unusable is an error rather than silently ignored.
  const appOriginProblem = appMcpOriginProblem(
    value(environment, "HYPEQUERY_APP_MCP_ORIGIN"),
    authURL,
  );
  if (appOriginProblem) errors.push(appOriginProblem);
  errors.push(...appLegalLinkProblems(environment));
  const gatewayExecutionLimits = parseGatewayExecutionLimits(environment, errors);
  const anthropicApiKey = value(environment, "ANTHROPIC_API_KEY");
  const assistantModel = value(environment, "ANTHROPIC_ASSISTANT_MODEL") || DEFAULT_ASSISTANT_MODEL;
  if (!(CLOUD_ASSISTANT_MODELS as readonly string[]).includes(assistantModel)) {
    errors.push(`ANTHROPIC_ASSISTANT_MODEL must be one of ${CLOUD_ASSISTANT_MODELS.join(", ")}.`);
  }
  const embedSigningKeys = parseEmbedSigningKeys(environment, errors);
  // resumable-stream reads REDIS_URL (or Vercel KV's KV_URL) itself; checked here so a typo fails at boot.
  const redisUrl = value(environment, "REDIS_URL") || value(environment, "KV_URL");
  if (redisUrl) validURL(redisUrl, "REDIS_URL", ["redis:", "rediss:"], errors);
  const feedbackFlag = value(environment, "BETA_FEEDBACK_ENABLED");
  if (feedbackFlag && feedbackFlag !== "true" && feedbackFlag !== "false") {
    errors.push('BETA_FEEDBACK_ENABLED must be "true" or "false".');
  }

  const region = cloudRegion(environment);
  if (region && !CLOUD_REGION_PATTERN.test(region)) {
    errors.push("HYPEQUERY_CLOUD_REGION must be a short lowercase name, such as eu.");
  }
  if (licenseKey(environment) && region) {
    errors.push(
      "HYPEQUERY_EE_LICENSE_KEY is for self-hosted instances: unset it or HYPEQUERY_CLOUD_REGION.",
    );
  }
  const badLicense = licenseProblem(environment);
  if (badLicense) errors.push(badLicense);
  const organizationCreators = parseOrganizationCreators(environment, errors);

  if (errors.length) {
    throw new Error(
      `Invalid server environment:\n${errors.map((error) => `- ${error}`).join("\n")}`,
    );
  }

  return {
    databaseURL,
    authSecret,
    authURL,
    resendKey,
    emailFrom,
    googleAuthEnabled: Boolean(signIn.google),
    signIn,
    gatewayExecutionLimits,
    anthropicEnabled: Boolean(anthropicApiKey),
    assistantModel: assistantModel as CloudAssistantModel,
    embedSigningKeys,
    // Feedback goes to us, so only our hosted deployment collects it.
    betaFeedbackEnabled: Boolean(region) && feedbackFlag !== "false",
    cloudRegion: region,
    instancePlan: instancePlan(environment),
    organizationCreators,
    ...(anthropicApiKey ? { anthropicApiKey } : {}),
    ...(redisUrl ? { redisUrl } : {}),
    ...(signIn.google
      ? { googleClientId: signIn.google.clientId, googleClientSecret: signIn.google.clientSecret }
      : {}),
  };
}

let cached: ServerEnvironment | undefined;

export function serverEnvironment() {
  cached ??= parseServerEnvironment(process.env);
  return cached;
}
