import { describe, expect, it, vi } from "vitest";

import { generateSealingKeyPair } from "@hypequery-app/execution-contract/local-sealing";

import { signLicense } from "@/lib/entitlements/license.fixtures";
import { parseServerEnvironment } from "./server-environment";

vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));

const base = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/hypequery",
  BETTER_AUTH_SECRET: "a-secure-development-secret-value",
  BETTER_AUTH_URL: "http://localhost:3000",
  AUTH_RESEND_KEY: "re_test",
  EMAIL_FROM: "login@example.com",
  NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "false",
  CLICKHOUSE_CREDENTIAL_KEYS: '{"1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}',
  CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: "1",
};

const hosted = { ...base, HYPEQUERY_CLOUD_REGION: "eu" };

describe("server environment", () => {
  it("accepts the documented local configuration", () => {
    expect(parseServerEnvironment(base)).toMatchObject({
      authURL: "http://localhost:3000",
      googleAuthEnabled: false,
    });
  });

  it("keeps beta feedback on by default and accepts an explicit kill switch", () => {
    expect(parseServerEnvironment(hosted).betaFeedbackEnabled).toBe(true);
    expect(
      parseServerEnvironment({ ...hosted, BETA_FEEDBACK_ENABLED: "false" }).betaFeedbackEnabled,
    ).toBe(false);
    // A self-hosted instance has nobody to send it to.
    expect(parseServerEnvironment(base).betaFeedbackEnabled).toBe(false);
    expect(() => parseServerEnvironment({ ...base, BETA_FEEDBACK_ENABLED: "yes" })).toThrow(
      /BETA_FEEDBACK_ENABLED/,
    );
  });

  it("accepts a sender name with an email address", () => {
    expect(
      parseServerEnvironment({
        ...base,
        EMAIL_FROM: "hypequery <login@example.com>",
      }),
    ).toMatchObject({
      emailFrom: "hypequery <login@example.com>",
    });
  });

  it("leaves embedding off without signing keys and reads them when configured", () => {
    expect(parseServerEnvironment(base).embedSigningKeys).toBeNull();
    const configured = parseServerEnvironment({
      ...base,
      EMBED_TOKEN_SIGNING_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 1).toString("base64") }),
      EMBED_TOKEN_CURRENT_KEY_ID: "k1",
    });
    expect(configured.embedSigningKeys?.currentKeyId).toBe("k1");
    expect(() => parseServerEnvironment({ ...base, EMBED_TOKEN_CURRENT_KEY_ID: "k1" })).toThrow(
      "EMBED_TOKEN_SIGNING_KEYS and EMBED_TOKEN_CURRENT_KEY_ID",
    );
  });

  it("enables the AI chat only with an Anthropic API key", () => {
    expect(parseServerEnvironment(base)).toMatchObject({ anthropicEnabled: false });
    expect(parseServerEnvironment(base).anthropicApiKey).toBeUndefined();
    expect(parseServerEnvironment({ ...base, ANTHROPIC_API_KEY: " sk-ant-test " })).toMatchObject({
      anthropicEnabled: true,
      anthropicApiKey: "sk-ant-test",
    });
  });

  it("starts with ANTHROPIC_ASSISTANT_MODEL unset or empty, on the default model", () => {
    const withoutModel: Record<string, string | undefined> = { ...base };
    delete withoutModel.ANTHROPIC_ASSISTANT_MODEL;
    expect(() => parseServerEnvironment(withoutModel)).not.toThrow();
    expect(parseServerEnvironment(withoutModel).assistantModel).toBe("claude-opus-5-5");
    expect(
      parseServerEnvironment({ ...withoutModel, ANTHROPIC_ASSISTANT_MODEL: "" }).assistantModel,
    ).toBe("claude-opus-5-5");
  });

  it("runs the app's chats on Opus 5.5 unless a supported, priced model is configured", () => {
    expect(parseServerEnvironment(base).assistantModel).toBe("claude-opus-5-5");
    expect(
      parseServerEnvironment({ ...base, ANTHROPIC_ASSISTANT_MODEL: " claude-sonnet-5-5 " })
        .assistantModel,
    ).toBe("claude-sonnet-5-5");
    expect(() =>
      parseServerEnvironment({ ...base, ANTHROPIC_ASSISTANT_MODEL: "claude-haiku-5-5" }),
    ).toThrow("ANTHROPIC_ASSISTANT_MODEL must be one of claude-opus-5-5, claude-sonnet-5-5.");
  });

  it("carries the gateway execution limits", () => {
    expect(
      parseServerEnvironment({ ...base, HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY: "4" }),
    ).toMatchObject({ gatewayExecutionLimits: { maxConcurrentPerIdentity: 4 } });
  });

  it("refuses to start with an invalid gateway limit", () => {
    expect(() =>
      parseServerEnvironment({ ...base, HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW: "0" }),
    ).toThrow(/HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW/);
  });

  it("refuses an app MCP origin or legal link it couldn't use", () => {
    expect(() =>
      parseServerEnvironment({
        ...base,
        HYPEQUERY_APP_MCP_ORIGIN: "https://mcp.hypequery.com",
        HYPEQUERY_PRIVACY_POLICY_URL: "https://hypequery.com/privacy",
        HYPEQUERY_TERMS_URL: "https://hypequery.com/terms",
      }),
    ).not.toThrow();
    expect(() =>
      parseServerEnvironment({
        ...base,
        HYPEQUERY_APP_MCP_ORIGIN: "https://mcp.hypequery.com/mcp",
      }),
    ).toThrow("HYPEQUERY_APP_MCP_ORIGIN must be a bare https origin");
    expect(() =>
      parseServerEnvironment({ ...base, HYPEQUERY_TERMS_URL: "hypequery.com/terms" }),
    ).toThrow("HYPEQUERY_TERMS_URL must be an https URL.");
    // The app origin itself: the middleware would serve only /mcp there.
    expect(() =>
      parseServerEnvironment({ ...base, HYPEQUERY_APP_MCP_ORIGIN: "http://localhost:3000/" }),
    ).toThrow("HYPEQUERY_APP_MCP_ORIGIN must be a different origin from BETTER_AUTH_URL");
  });

  it("rejects a malformed sender address", () => {
    expect(() =>
      parseServerEnvironment({
        ...base,
        EMAIL_FROM: "hypequery <invalid>",
      }),
    ).toThrow(/EMAIL_FROM must be a valid email address/);
  });

  it("requires production KMS and HTTPS configuration", () => {
    expect(() => parseServerEnvironment({ ...hosted, NODE_ENV: "production" })).toThrow(
      /BETTER_AUTH_URL must use https[\s\S]*AWS_REGION/,
    );
  });

  describe("Google Cloud KMS (decision 0027)", () => {
    const ring = "projects/hypequery-prod/locations/europe-west3/keyRings/hypequery/cryptoKeys";
    const vercelProduction = {
      ...hosted,
      NODE_ENV: "production",
      VERCEL: "1",
      BETTER_AUTH_URL: "https://app.hypequery.com",
      GCP_KMS_CREDENTIALS_KEY: `${ring}/clickhouse-credentials`,
      GCP_KMS_WEB_SECRETS_KEY: `${ring}/web-secrets`,
      GCP_WORKLOAD_IDENTITY_PROVIDER:
        "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/vercel/providers/vercel",
    };

    it("satisfies production on Vercel without any AWS variable, or with AWS_REGION alone", () => {
      expect(() => parseServerEnvironment(vercelProduction)).not.toThrow();
      expect(() =>
        parseServerEnvironment({ ...vercelProduction, AWS_REGION: "eu-central-1" }),
      ).not.toThrow();
    });

    it("requires workload identity on Vercel and refuses key files", () => {
      expect(() =>
        parseServerEnvironment({ ...vercelProduction, GCP_WORKLOAD_IDENTITY_PROVIDER: "" }),
      ).toThrow(/requires GCP_WORKLOAD_IDENTITY_PROVIDER/);
      expect(() =>
        parseServerEnvironment({
          ...vercelProduction,
          GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key.json",
        }),
      ).toThrow(/service account key file/);
    });

    it("requires two distinct, well-formed keys", () => {
      expect(() =>
        parseServerEnvironment({ ...vercelProduction, GCP_KMS_WEB_SECRETS_KEY: "" }),
      ).toThrow(/must be configured together/);
      expect(() =>
        parseServerEnvironment({
          ...vercelProduction,
          GCP_KMS_WEB_SECRETS_KEY: vercelProduction.GCP_KMS_CREDENTIALS_KEY,
        }),
      ).toThrow(/must be different keys/);
      expect(() =>
        parseServerEnvironment({
          ...vercelProduction,
          GCP_KMS_CREDENTIALS_KEY: `${ring}/clickhouse-credentials/cryptoKeyVersions/1`,
        }),
      ).toThrow(/GCP_KMS_CREDENTIALS_KEY must be a Cloud KMS crypto key name/);
    });

    it("uses the service account on Cloud Run, never a Vercel provider or a key file", () => {
      const cloudRun = {
        ...vercelProduction,
        VERCEL: undefined,
        K_SERVICE: "hypequery-web",
        HYPEQUERY_TRUSTED_PROXY_HOPS: "1",
      };
      expect(() =>
        parseServerEnvironment({ ...cloudRun, GCP_WORKLOAD_IDENTITY_PROVIDER: undefined }),
      ).not.toThrow();
      expect(() => parseServerEnvironment(cloudRun)).toThrow(
        /leave GCP_WORKLOAD_IDENTITY_PROVIDER unset/,
      );
      expect(() =>
        parseServerEnvironment({
          ...cloudRun,
          GCP_WORKLOAD_IDENTITY_PROVIDER: undefined,
          GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key.json",
        }),
      ).toThrow(/Cloud Run production must not use a Google service account key file/);
    });

    it("requires a trusted proxy hop on Cloud Run, so callers don't share one bucket", () => {
      expect(() =>
        parseServerEnvironment({
          ...vercelProduction,
          VERCEL: undefined,
          GCP_WORKLOAD_IDENTITY_PROVIDER: undefined,
          K_SERVICE: "hypequery-web",
        }),
      ).toThrow(/Cloud Run production needs HYPEQUERY_TRUSTED_PROXY_HOPS/);
    });

    it("refuses static AWS keys on Vercel with Google KMS too", () => {
      expect(() =>
        parseServerEnvironment({ ...vercelProduction, AWS_ACCESS_KEY_ID: "not-allowed" }),
      ).toThrow(/must not use long-lived AWS access keys/);
    });

    it("reads the trusted proxy hop count only as a small whole number", () => {
      expect(() =>
        parseServerEnvironment({ ...vercelProduction, HYPEQUERY_TRUSTED_PROXY_HOPS: "1" }),
      ).not.toThrow();
      expect(() =>
        parseServerEnvironment({ ...vercelProduction, HYPEQUERY_TRUSTED_PROXY_HOPS: "one" }),
      ).toThrow(/HYPEQUERY_TRUSTED_PROXY_HOPS/);
    });

    it("refuses AWS and Google KMS together", () => {
      expect(() =>
        parseServerEnvironment({
          ...vercelProduction,
          AWS_REGION: "eu-central-1",
          CLICKHOUSE_KMS_KEY_ID: "alias/hypequery-cloud",
          AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/cloud",
        }),
      ).toThrow(/not both/);
    });
  });

  it("requires complete Google credentials when enabled", () => {
    expect(() =>
      parseServerEnvironment({
        ...base,
        NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "true",
        GOOGLE_CLIENT_ID: "client",
      }),
    ).toThrow(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET[\s\S]*credentials are missing/);
  });

  it("rejects long-lived AWS credentials on Vercel", () => {
    expect(() =>
      parseServerEnvironment({
        ...base,
        NODE_ENV: "production",
        BETTER_AUTH_URL: "https://cloud.example.com",
        AWS_REGION: "eu-central-1",
        CLICKHOUSE_KMS_KEY_ID: "alias/hypequery-cloud",
        VERCEL: "1",
        AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/cloud",
        AWS_ACCESS_KEY_ID: "not-allowed",
      }),
    ).toThrow(/must not use long-lived AWS access keys/);
  });

  describe("sealing keys instead of a KMS (decision 0034 §6)", () => {
    const pair = generateSealingKeyPair();
    const selfHostedProduction = {
      ...base,
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://hypequery.example.com",
      CLICKHOUSE_CREDENTIAL_KEYS: undefined,
      CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: undefined,
      HYPEQUERY_SEALING_PUBLIC_KEY: pair.publicKey,
      HYPEQUERY_WEB_SECRETS_KEYS: "1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.net",
    };

    it("lets a self-hosted instance run in production without a KMS", () => {
      expect(() => parseServerEnvironment(selfHostedProduction)).not.toThrow();
      expect(() =>
        parseServerEnvironment({
          ...selfHostedProduction,
          HYPEQUERY_SEALING_PUBLIC_KEY: undefined,
        }),
      ).toThrow(/configured together/);
      expect(() =>
        parseServerEnvironment({
          ...selfHostedProduction,
          HYPEQUERY_SEALING_PUBLIC_KEY: undefined,
          HYPEQUERY_WEB_SECRETS_KEYS: undefined,
        }),
      ).toThrow(/Production needs sealing keys/);
    });

    it("never accepts them on our hosted deployment, or beside a KMS", () => {
      expect(() =>
        parseServerEnvironment({ ...selfHostedProduction, HYPEQUERY_CLOUD_REGION: "eu" }),
      ).toThrow(/our hosted deployment uses a KMS[\s\S]*Production needs a KMS/);
      expect(() =>
        parseServerEnvironment({
          ...selfHostedProduction,
          AWS_REGION: "eu-central-1",
          CLICKHOUSE_KMS_KEY_ID: "alias/hypequery-cloud",
        }),
      ).toThrow(/Configure a KMS or HYPEQUERY_SEALING_PUBLIC_KEY, not both/);
    });

    it("refuses the executor's private key on the web tier", () => {
      expect(() =>
        parseServerEnvironment({
          ...selfHostedProduction,
          HYPEQUERY_SEALING_PRIVATE_KEYS: pair.privateKey,
        }),
      ).toThrow(/belongs to the executor only/);
      expect(() =>
        parseServerEnvironment({
          ...selfHostedProduction,
          HYPEQUERY_SEALING_PUBLIC_KEY: pair.privateKey,
        }),
      ).toThrow(/holds a private key/);
    });
  });

  it("checks the ClickHouse allowlists at boot (decision 0034 §7)", () => {
    const allowlist = {
      HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "clickhouse",
      HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: "10.0.0.0/8",
    };
    expect(() => parseServerEnvironment({ ...base, ...allowlist })).not.toThrow();
    expect(() => parseServerEnvironment({ ...hosted, ...allowlist })).toThrow(
      /are for self-hosted instances/,
    );
    expect(() =>
      parseServerEnvironment({ ...base, HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: "10.0.0.0/40" }),
    ).toThrow(/HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES/);
  });

  describe("the customer domain and a one-machine trial (decision 0034 §8)", () => {
    const selfHosted = {
      ...base,
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://hypequery.example.com",
      CLICKHOUSE_CREDENTIAL_KEYS: undefined,
      CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: undefined,
      HYPEQUERY_SEALING_PUBLIC_KEY: generateSealingKeyPair().publicKey,
      HYPEQUERY_WEB_SECRETS_KEYS: "1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    };

    it("is required in self-hosted production, so a hosted deploy without its region can't boot quietly", () => {
      expect(() => parseServerEnvironment(selfHosted)).toThrow(
        /HYPEQUERY_CUSTOMER_DOMAIN is required/,
      );
      expect(() =>
        parseServerEnvironment({
          ...selfHosted,
          HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.net",
        }),
      ).not.toThrow();
      expect(() =>
        parseServerEnvironment({ ...selfHosted, HYPEQUERY_CUSTOMER_DOMAIN: "example.com" }),
      ).toThrow(/must not contain the app's own host/);
    });

    it("lets a self-hosted production build run over http on localhost", () => {
      const trial = {
        ...selfHosted,
        BETTER_AUTH_URL: "http://localhost:3000",
        HYPEQUERY_CUSTOMER_DOMAIN: "customers.localhost:3000",
      };
      expect(() => parseServerEnvironment(trial)).not.toThrow();
      expect(() =>
        parseServerEnvironment({ ...trial, BETTER_AUTH_URL: "http://hypequery.example.com" }),
      ).toThrow(/BETTER_AUTH_URL must use https in production/);
    });
  });

  describe("hosted or self-hosted (decision 0034)", () => {
    it("is a self-hosted instance on the open plan unless told otherwise", () => {
      expect(parseServerEnvironment(base)).toMatchObject({
        cloudRegion: null,
        instancePlan: "oss",
      });
    });

    it("reads a self-hosted plan from the licence key", () => {
      expect(
        parseServerEnvironment({ ...base, HYPEQUERY_EE_LICENSE_KEY: signLicense() }).instancePlan,
      ).toBe("self-hosted:enterprise");
    });

    it("starts on the open plan when the licence has ended: a lapse never stops an instance", () => {
      const lapsed = signLicense({ expiresAt: "2020-01-01T00:00:00.000Z" });
      expect(
        parseServerEnvironment({ ...base, HYPEQUERY_EE_LICENSE_KEY: lapsed }).instancePlan,
      ).toBe("oss");
    });

    it("refuses a licence key it doesn't recognise, so a typo isn't a silent downgrade", () => {
      for (const key of ["hq_ee_example", signLicense().slice(0, -4), "example"]) {
        expect(() => parseServerEnvironment({ ...base, HYPEQUERY_EE_LICENSE_KEY: key })).toThrow(
          /HYPEQUERY_EE_LICENSE_KEY/,
        );
      }
    });

    it("reads who may create organisations, and needs a licence for it, ended or not", () => {
      const creators = { ...base, HYPEQUERY_ALLOWED_ORG_CREATORS: "Ada@example.com" };
      expect(parseServerEnvironment(base).organizationCreators).toBeNull();
      expect(() => parseServerEnvironment(creators)).toThrow(/needs an enterprise licence/);
      for (const expiresAt of [undefined, "2020-01-01T00:00:00.000Z"]) {
        const key = signLicense({ expiresAt });
        expect(
          parseServerEnvironment({ ...creators, HYPEQUERY_EE_LICENSE_KEY: key })
            .organizationCreators,
        ).toEqual(["ada@example.com"]);
      }
      expect(parseServerEnvironment(hosted).organizationCreators).toBeNull();
      expect(() => parseServerEnvironment({ ...creators, ...hosted })).toThrow(
        /HYPEQUERY_ALLOWED_ORG_CREATORS is for self-hosted instances/,
      );
    });

    it("has no instance plan in our hosted deployment, and refuses a licence key there", () => {
      expect(parseServerEnvironment(hosted)).toMatchObject({
        cloudRegion: "eu",
        instancePlan: null,
      });
      expect(() =>
        parseServerEnvironment({ ...hosted, HYPEQUERY_EE_LICENSE_KEY: signLicense() }),
      ).toThrow(/is for self-hosted instances/);
      for (const region of ["EU", "eu west", "1eu"]) {
        expect(() => parseServerEnvironment({ ...base, HYPEQUERY_CLOUD_REGION: region })).toThrow(
          /HYPEQUERY_CLOUD_REGION/,
        );
      }
    });
  });
});
