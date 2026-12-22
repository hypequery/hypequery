import { SHA256_HEX } from "@/lib/id-patterns";
import { authenticateDeploymentCredential } from "@/lib/deployment-credentials/store";
import {
  beginDeploymentOperation,
  markDeploymentOperationFailed,
} from "@/lib/control-plane/deployment-operations";
import {
  assertDeploymentSubmissionGuard,
  parseDeploymentSubmissionGuard,
  withDeploymentSubmissionGuard,
} from "./deployment-guard";
import { readCurrentDeploymentGuardState } from "./deployment-guard-store";
import {
  draftStagingUrl,
  parseDraftName,
  withDraftSubmission,
  type DraftSubmission,
} from "./drafts";
import { withIntakeWarnings } from "./source-databases";

const SUBMISSION_PATH = "/v1/deployments/submissions";

type FetchHandler = (request: Request) => Promise<Response>;

type OperationHandlerDependencies = {
  authenticate: typeof authenticateDeploymentCredential;
  begin: typeof beginDeploymentOperation;
  fail: typeof markDeploymentOperationFailed;
  current: typeof readCurrentDeploymentGuardState;
};

const defaultDependencies: OperationHandlerDependencies = {
  authenticate: authenticateDeploymentCredential,
  begin: beginDeploymentOperation,
  fail: markDeploymentOperationFailed,
  current: readCurrentDeploymentGuardState,
};

function bearerToken(request: Request) {
  const authorization = request.headers.get("authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : null;
}

function identityHeader(request: Request, name: string) {
  const value = request.headers.get(name);
  return value && SHA256_HEX.test(value) ? value : null;
}

async function responseError(response: Response) {
  const fallback = {
    code: "HQ_DEPLOYMENT_FAILED",
    message: "The deployment submission could not be completed.",
  };
  try {
    const input = (await response.clone().json()) as {
      error?: { code?: unknown; message?: unknown };
    };
    return {
      code: typeof input.error?.code === "string" ? input.error.code : fallback.code,
      message: typeof input.error?.message === "string" ? input.error.message : fallback.message,
    };
  } catch {
    return fallback;
  }
}

function internalResponse() {
  return Response.json(
    {
      error: {
        code: "HQ_CONTROL_INTERNAL",
        message: "The deployment operation could not be started.",
      },
    },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}

function intakeErrorResponse(error: unknown) {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    !("status" in error) ||
    typeof error.code !== "string" ||
    typeof error.status !== "number"
  ) {
    return null;
  }
  return Response.json(
    { error: { code: error.code, message: error.message } },
    { status: error.status, headers: { "Cache-Control": "no-store" } },
  );
}

/** Adds fields to a successful intake response; the CLI ignores fields it doesn't know. */
async function withResponseFields(response: Response, fields: Record<string, unknown>) {
  const body = (await response.json()) as Record<string, unknown>;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json({ ...body, ...fields }, { status: response.status, headers });
}

function draftFields({ project, draftId, name }: NonNullable<DraftSubmission["result"]>) {
  return { draft: { draftId, name, stagingUrl: draftStagingUrl(project, draftId) } };
}

/** Runs the intake and adds any warnings the store recorded (decision 0018 §4). */
async function withWarnings(
  run: () => Promise<Response>,
  extra: () => Record<string, unknown> = () => ({}),
) {
  const warnings: string[] = [];
  const response = await withIntakeWarnings(warnings, run);
  if (!response.ok) return response;
  const fields = { ...extra(), ...(warnings.length > 0 ? { warnings } : {}) };
  return Object.keys(fields).length > 0 ? withResponseFields(response, fields) : response;
}

export function withDeploymentOperationTracking(
  handler: FetchHandler,
  dependencies: OperationHandlerDependencies = defaultDependencies,
): FetchHandler {
  return async (request) => {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== SUBMISSION_PATH) {
      return handler(request);
    }

    const releaseIdentity = identityHeader(request, "x-hypequery-release-identity");
    const bundleIdentity = identityHeader(request, "x-hypequery-bundle-identity");
    const token = bearerToken(request);
    // The attempt this request began; null when another submission owns the row.
    let attempt: number | null = null;
    let guard;
    let draftName;

    try {
      guard = parseDeploymentSubmissionGuard(request);
      draftName = parseDraftName(request);
    } catch (error) {
      return intakeErrorResponse(error) ?? internalResponse();
    }

    // A draft save is not a deployment: no guard against the live revision and
    // no operation, so the release list never shows it.
    if (draftName) {
      const draft: DraftSubmission = { name: draftName };
      return withWarnings(
        () => withDraftSubmission(draft, () => handler(request)),
        () => (draft.result ? draftFields(draft.result) : {}),
      );
    }

    if (releaseIdentity && bundleIdentity && token?.startsWith("hqdp_")) {
      const credential = await dependencies.authenticate(token);
      if (credential) {
        try {
          assertDeploymentSubmissionGuard(
            guard,
            await dependencies.current(credential.projectId),
            releaseIdentity,
          );
          attempt = await dependencies.begin({
            releaseIdentity,
            bundleIdentity,
            projectId: credential.projectId,
            createdByUserId: credential.createdByUserId,
            createdByCredentialId: credential.credentialId,
          });
        } catch (error) {
          const response = intakeErrorResponse(error);
          if (response) return response;
          console.error("Could not begin deployment operation.", error);
          return internalResponse();
        }
      }
    }

    try {
      const response = await withWarnings(() =>
        withDeploymentSubmissionGuard(guard, () => handler(request)),
      );
      if (attempt !== null && releaseIdentity && !response.ok) {
        await dependencies
          .fail(releaseIdentity, await responseError(response), attempt)
          .catch((error) => {
            console.error("Could not record deployment failure.", error);
          });
      }
      return response;
    } catch (error) {
      if (attempt !== null && releaseIdentity) {
        await dependencies
          .fail(
            releaseIdentity,
            {
              code: "HQ_CONTROL_INTERNAL",
              message: "The deployment submission could not be completed.",
            },
            attempt,
          )
          .catch((failureError) => {
            console.error("Could not record deployment failure.", failureError);
          });
      }
      throw error;
    }
  };
}
