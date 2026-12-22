import { getVercelOidcToken } from "@vercel/oidc";
import {
  createGcpKmsRestClient,
  gcpCryptoKeyName,
  metadataServerAccessToken,
  openWithGcpKms,
  sealWithGcpKms,
  workloadIdentityAccessToken,
  type AccessTokenSource,
  type GcpKmsClient,
} from "@hypequery-app/execution-contract/gcp-kms";
import { kmsPurposeOf } from "@hypequery-app/execution-contract/kms";
import { CLICKHOUSE_SECRET_PURPOSE } from "@hypequery-app/execution-contract";

import type { SecretCipher } from "./cipher";

export type GcpKmsKeys = {
  /** ClickHouse credentials. The web runtime holds `cryptoKeyEncrypter` only (decision 0021). */
  readonly credentialsKey: string;
  /** The app's own secrets (OIDC client secrets, refresh tokens): `cryptoKeyEncrypterDecrypter`. */
  readonly webSecretsKey: string;
};

/**
 * Cloud KMS has no IAM condition on the wrap's additional data, so purposes
 * are separated by key: a ClickHouse credential is wrapped under a key this
 * runtime cannot decrypt with, whatever else goes wrong in it.
 */
function keyForContext(keys: GcpKmsKeys, context: string) {
  return kmsPurposeOf(context) === CLICKHOUSE_SECRET_PURPOSE
    ? keys.credentialsKey
    : keys.webSecretsKey;
}

export function createGcpKmsSecretCipher(client: GcpKmsClient, keys: GcpKmsKeys): SecretCipher {
  return {
    encrypt(plaintext, context) {
      return sealWithGcpKms(client, keyForContext(keys, context), plaintext, context);
    },
    decrypt(payload, context) {
      return openWithGcpKms(client, keyForContext(keys, context), payload, context);
    },
  };
}

export function gcpKmsKeysFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): GcpKmsKeys {
  return {
    credentialsKey: gcpCryptoKeyName(
      environment.GCP_KMS_CREDENTIALS_KEY,
      "GCP_KMS_CREDENTIALS_KEY",
    ),
    webSecretsKey: gcpCryptoKeyName(environment.GCP_KMS_WEB_SECRETS_KEY, "GCP_KMS_WEB_SECRETS_KEY"),
  };
}

/**
 * On Vercel, the deployment's OIDC token is exchanged through workload identity
 * federation; anywhere else on Google (Cloud Run), the attached service account
 * is used. Neither path has a key file.
 */
export function gcpAccessTokenFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): AccessTokenSource {
  const audience = environment.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim();
  if (audience) {
    return workloadIdentityAccessToken({ audience, subjectToken: () => getVercelOidcToken() });
  }
  return metadataServerAccessToken();
}

const ciphers = new Map<string, SecretCipher>();

/**
 * One cipher per configuration, so its access token is cached across calls:
 * callers ask for the runtime cipher on every request, and a new token source
 * each time would mean an STS exchange before every KMS call.
 */
export function gcpKmsSecretCipherFromEnvironment(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SecretCipher {
  const keys = gcpKmsKeysFromEnvironment(environment);
  const cacheKey = [
    keys.credentialsKey,
    keys.webSecretsKey,
    environment.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() ?? "",
  ].join("\0");
  let cipher = ciphers.get(cacheKey);
  if (!cipher) {
    cipher = createGcpKmsSecretCipher(
      createGcpKmsRestClient(gcpAccessTokenFromEnvironment(environment)),
      keys,
    );
    ciphers.set(cacheKey, cipher);
  }
  return cipher;
}
