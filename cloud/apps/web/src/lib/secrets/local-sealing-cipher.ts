import { CLICKHOUSE_SECRET_PURPOSE } from "@hypequery-app/execution-contract";
import { kmsPurposeOf } from "@hypequery-app/execution-contract/kms";
import {
  isSealingPrivateKey,
  sealingPublicKey,
  sealWithPublicKey,
  type SealingPublicKey,
} from "@hypequery-app/execution-contract/local-sealing";

import { createAesGcmSecretCipher, type SecretCipher } from "./cipher";

/**
 * Secrets without a KMS (decision 0034 §6). Purposes are separated by key, as
 * with Google Cloud KMS: a ClickHouse credential is sealed to the executor's
 * public key, which this runtime cannot open, and the app's own secrets (OIDC
 * client secrets, refresh tokens) use a key only this runtime holds.
 */

export const SEALING_PUBLIC_KEY = "HYPEQUERY_SEALING_PUBLIC_KEY";
export const SEALING_PRIVATE_KEYS = "HYPEQUERY_SEALING_PRIVATE_KEYS";
export const WEB_SECRETS_KEYS = "HYPEQUERY_WEB_SECRETS_KEYS";

type Environment = Readonly<Record<string, string | undefined>>;

export type WebSecretsKeys = {
  readonly keys: Readonly<Record<string, string>>;
  /** The highest version: new secrets are written with it. */
  readonly currentVersion: number;
};

/**
 * `HYPEQUERY_WEB_SECRETS_KEYS` is `version:key` pairs, comma-separated, each
 * key 32 bytes in base64 (`1:$(openssl rand -base64 32)`). Rotating adds a
 * pair with a higher version; older pairs stay while secrets written with
 * them remain.
 */
export function parseWebSecretsKeys(value: string | undefined): WebSecretsKeys {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error(`${WEB_SECRETS_KEYS} is required.`);
  const keys: Record<string, string> = {};
  for (const entry of entries) {
    const match = /^([1-9][0-9]{0,5}):([A-Za-z0-9+/]{43}=)$/.exec(entry);
    if (!match || Buffer.from(match[2]!, "base64").byteLength !== 32) {
      throw new Error(
        `${WEB_SECRETS_KEYS} must be version:key pairs, each key 32 bytes in base64 (1:<openssl rand -base64 32>).`,
      );
    }
    if (keys[match[1]!]) throw new Error(`${WEB_SECRETS_KEYS} repeats version ${match[1]}.`);
    keys[match[1]!] = match[2]!;
  }
  return { keys, currentVersion: Math.max(...Object.keys(keys).map(Number)) };
}

export function isLocalSealingConfigured(environment: Environment): boolean {
  return Boolean(environment[SEALING_PUBLIC_KEY]?.trim());
}

/** What is wrong with the sealing configuration, for the boot check. Empty when it is usable. */
export function localSealingProblems(environment: Environment): string[] {
  const problems: string[] = [];
  const publicKey = environment[SEALING_PUBLIC_KEY]?.trim();
  const webKeys = environment[WEB_SECRETS_KEYS]?.trim();
  if (environment[SEALING_PRIVATE_KEYS]?.trim()) {
    problems.push(
      `${SEALING_PRIVATE_KEYS} belongs to the executor only: with it the web tier could read ClickHouse credentials.`,
    );
  }
  if (!publicKey && !webKeys) return problems;
  if (!publicKey || !webKeys) {
    problems.push(`${SEALING_PUBLIC_KEY} and ${WEB_SECRETS_KEYS} must be configured together.`);
    return problems;
  }
  if (isSealingPrivateKey(publicKey)) {
    problems.push(`${SEALING_PUBLIC_KEY} holds a private key. It takes the public half.`);
  } else {
    try {
      sealingPublicKey(publicKey, SEALING_PUBLIC_KEY);
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  try {
    parseWebSecretsKeys(webKeys);
  } catch (error) {
    problems.push((error as Error).message);
  }
  return problems;
}

export function createLocalSealingCipher(
  recipient: SealingPublicKey,
  webSecrets: WebSecretsKeys,
): SecretCipher {
  const own = createAesGcmSecretCipher(webSecrets.keys, webSecrets.currentVersion);
  const sealed = (context: string) => kmsPurposeOf(context) === CLICKHOUSE_SECRET_PURPOSE;
  return {
    async encrypt(plaintext, context) {
      return sealed(context)
        ? sealWithPublicKey(recipient, plaintext, context)
        : own.encrypt(plaintext, context);
    },
    async decrypt(payload, context) {
      if (sealed(context)) {
        throw new Error("ClickHouse credentials are read only by the execution service.");
      }
      return own.decrypt(payload, context);
    },
  };
}

const ciphers = new Map<string, SecretCipher>();

export function localSealingCipherFromEnvironment(
  environment: Environment = process.env,
): SecretCipher {
  const problems = localSealingProblems(environment);
  if (problems.length > 0) throw new Error(problems[0]);
  const cacheKey = `${environment[SEALING_PUBLIC_KEY]}\0${environment[WEB_SECRETS_KEYS]}`;
  let cipher = ciphers.get(cacheKey);
  if (!cipher) {
    cipher = createLocalSealingCipher(
      sealingPublicKey(environment[SEALING_PUBLIC_KEY], SEALING_PUBLIC_KEY),
      parseWebSecretsKeys(environment[WEB_SECRETS_KEYS]),
    );
    ciphers.set(cacheKey, cipher);
  }
  return cipher;
}
