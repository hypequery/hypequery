import { z } from "zod";
import { DeploymentActivationError } from "@hypequery/deployment";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { authorizeVersionRequest, type VersionParams } from "@/lib/deployments/version-request";
import { findProjectVersion, rollbackProjectVersion } from "@/lib/deployments/version-service";
import {
  noStoreJson as json,
  activationErrorResponse,
} from "@/lib/deployments/activation-response";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const bodySchema = z.object({ expectedRevision: z.string().regex(SHA256_HEX) }).strict();
export async function POST(request: Request, { params }: VersionParams) {
  const auth = await authorizeVersionRequest(request, true, { wholeModel: "publish" });
  if (auth.response) return auth.response;
  const version = await findProjectVersion(auth.target, (await params).version);
  if (!version) return json({ error: "Production version not found." }, 404);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter the current Production revision." }, 400);
  try {
    const result = await rollbackProjectVersion({
      target: auth.target,
      userId: auth.userId,
      version,
      expectedRevision: parsed.data.expectedRevision,
    });
    if (result.status === "conflict")
      return json(
        { error: "Production changed. Refresh before rolling back.", current: result.current },
        409,
      );
    return json(
      { status: result.status, activation: result.activation, version },
      result.status === "activated" ? 201 : 200,
    );
  } catch (error) {
    if (error instanceof DeploymentActivationError) return activationErrorResponse(error);
    console.error("Version rollback failed.", error);
    return json({ error: "Could not roll back Production." }, 500);
  }
}
