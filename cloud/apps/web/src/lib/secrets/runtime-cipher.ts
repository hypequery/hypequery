import { localSecretCipherFromEnvironment, type SecretCipher } from "./cipher";
import { awsKmsSecretCipherFromEnvironment } from "./aws-kms-cipher";
import { gcpKmsSecretCipherFromEnvironment } from "./gcp-kms-cipher";
import {
  isLocalSealingConfigured,
  localSealingCipherFromEnvironment,
} from "./local-sealing-cipher";

/**
 * Google Cloud KMS when `GCP_KMS_CREDENTIALS_KEY` is set (decision 0027), AWS
 * KMS when `CLICKHOUSE_KMS_KEY_ID` is, local sealing when
 * `HYPEQUERY_SEALING_PUBLIC_KEY` is (decision 0034 §6), the development key
 * ring only outside production. `parseServerEnvironment` refuses two KMS
 * providers at once, and local sealing on our hosted deployment.
 */
export function secretCipherForRuntime(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SecretCipher {
  if (environment.GCP_KMS_CREDENTIALS_KEY?.trim()) {
    return gcpKmsSecretCipherFromEnvironment(environment);
  }

  if (environment.CLICKHOUSE_KMS_KEY_ID) {
    return awsKmsSecretCipherFromEnvironment(environment);
  }

  if (isLocalSealingConfigured(environment)) {
    return localSealingCipherFromEnvironment(environment);
  }

  if (environment.NODE_ENV === "production") {
    throw new Error(
      "Secrets in production need a KMS (AWS or Google Cloud) or, on a self-hosted instance, sealing keys (HYPEQUERY_SEALING_PUBLIC_KEY).",
    );
  }

  return localSecretCipherFromEnvironment(environment);
}
