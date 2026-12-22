import { parseServerEnvironment } from "../config/server-environment";

type Environment = Readonly<Record<string, string | undefined>>;

export type ReadinessChecks = {
  configuration: "pass" | "fail";
  database: "pass" | "fail" | "skipped";
};

export type ReadinessResult = {
  ready: boolean;
  checks: ReadinessChecks;
};

export function hasRequiredConfiguration(environment: Environment) {
  try {
    parseServerEnvironment(environment);
    return true;
  } catch {
    return false;
  }
}

async function bounded<T>(work: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Readiness check timed out.")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkReadiness({
  environment = process.env,
  checkDatabase,
  timeoutMs = 3_000,
}: {
  environment?: Environment;
  checkDatabase: () => Promise<unknown>;
  timeoutMs?: number;
}): Promise<ReadinessResult> {
  if (!hasRequiredConfiguration(environment)) {
    return {
      ready: false,
      checks: { configuration: "fail", database: "skipped" },
    };
  }

  try {
    await bounded(checkDatabase(), timeoutMs);
    return {
      ready: true,
      checks: { configuration: "pass", database: "pass" },
    };
  } catch {
    return {
      ready: false,
      checks: { configuration: "pass", database: "fail" },
    };
  }
}
