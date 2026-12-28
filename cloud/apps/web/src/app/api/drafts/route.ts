import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { publishedRevisionForVersion, parseVersionLabel } from "@/lib/deployments/versions";
import { z } from "zod";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";
import { createWorkingDraft } from "@/lib/semantic-draft/draft/store";
import { firstPublishDraftRefusal } from "@/lib/deployments/first-publish";
import { validateDraftName } from "@/lib/control-plane/drafts";
import { draftResourceError } from "@/lib/deployments/draft-resource";
import { can } from "@/lib/organizations/capabilities";
import { NextResponse } from "next/server";
import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";

const TIMED_OUT = "Connection timed out";

import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";

const createSchema = z
  .object({
    name: z.string(),
    fromVersion: z
      .string()
      .refine((value) => parseVersionLabel(value) !== null)
      .optional(),
    fromRevision: z.string().regex(SHA256_HEX).optional(),
  })
  .strict()
  .refine((input) => input.fromRevision === undefined || input.fromVersion === undefined);

const noStoreHeaders = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!can(context.membership.role, "workspace:view"))
    return NextResponse.json(
      { error: "Your role cannot view drafts." },
      { status: 403, headers: noStoreHeaders },
    );
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  return NextResponse.json(
    {
      drafts: target
        ? await listProjectDrafts(
            target.project.id,
            new URL(request.url).searchParams.get("archived") === "true",
          )
        : [],
    },
    { headers: noStoreHeaders },
  );
}

/** Create a named app working copy from current or selected published history. */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  const parsed = createSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter a name and a valid published revision." }, 400);
  try {
    validateDraftName(parsed.data.name);
    const refusal = await firstPublishDraftRefusal(auth.target, auth.userId);
    if (refusal) return json({ error: refusal, code: "first-publish-pending" }, 409);
    let fromRevision = parsed.data.fromRevision;
    if (parsed.data.fromVersion) {
      const revision = await publishedRevisionForVersion(
        auth.target.project.id,
        parseVersionLabel(parsed.data.fromVersion)!,
      );
      if (!revision) return json({ error: "Production version not found." }, 404);
      fromRevision = revision;
    }
    const draft = await createWorkingDraft(auth.target, auth.userId, {
      name: parsed.data.name,
      fromRevision,
    });
    return json(
      {
        draft: {
          id: draft.deploymentDraftId,
          name: draft.name,
          revision: draft.revision,
          createdByUserId: draft.createdByUserId,
        },
      },
      201,
    );
  } catch (error) {
    // A new draft reads the current tables first. This connection has worked before, so a
    // timeout is most often a service waking from idle, not a wrong host or port.
    if (error instanceof ClickHouseConnectionError && error.message.startsWith(TIMED_OUT))
      return json(
        {
          error:
            "ClickHouse took too long to answer, so the draft wasn't created. A new draft starts by reading your tables. If the service was idle it may still be waking up: try again in a moment.",
        },
        502,
      );
    return draftResourceError(error, "create the draft");
  }
}
