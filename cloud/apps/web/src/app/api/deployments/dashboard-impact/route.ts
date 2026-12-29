import { SHA256_HEX } from "@/lib/id-patterns";
import { noStoreJson as json } from "@/lib/deployments/activation-response";
import { authorizeVersionRequest } from "@/lib/deployments/version-request";
import { findProjectVersion } from "@/lib/deployments/version-service";
import { readReleaseDashboardBreakage } from "@/lib/deployments/impact/release-dashboard-impact";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The dashboard tiles a release would break if made live, by
 * `release` (its identity) or `version` (a Production version label, for
 * rollbacks). Read-only and advisory: activation never waits on it.
 */
export async function GET(request: Request) {
  const auth = await authorizeVersionRequest(request, false, { wholeModel: true });
  if (auth.response) return auth.response;
  const query = new URL(request.url).searchParams;
  let releaseIdentity = query.get("release");
  const label = query.get("version");
  if (!releaseIdentity && label)
    releaseIdentity = (await findProjectVersion(auth.target, label))?.releaseIdentity ?? null;
  if (!releaseIdentity || !SHA256_HEX.test(releaseIdentity))
    return json({ error: "Release not found." }, 404);
  try {
    const breakage = await readReleaseDashboardBreakage({
      projectId: auth.target.project.id,
      target: auth.target.target,
      releaseIdentity,
      viewerUserId: auth.userId,
    });
    if (!breakage) return json({ error: "Release not found." }, 404);
    return json({ breakage }, 200);
  } catch (error) {
    console.error("Could not read dashboard impact.", error);
    return json({ error: "Could not check dashboards." }, 503);
  }
}
