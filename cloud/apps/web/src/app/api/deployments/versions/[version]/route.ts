import { authorizeVersionRequest, type VersionParams } from "@/lib/deployments/version-request";
import { readProjectVersion } from "@/lib/deployments/version-service";
import { noStoreJson as json } from "@/lib/deployments/activation-response";
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: VersionParams) {
  const auth = await authorizeVersionRequest(request, false, { wholeModel: true });
  if (auth.response) return auth.response;
  const result = await readProjectVersion(auth.target, (await params).version);
  if (result.status === "not-found") return json({ error: "Production version not found." }, 404);
  if (result.status === "unavailable")
    return json({ error: "Production version is unavailable." }, 503);
  return json({ version: result.version, contract: result.contract }, 200);
}
