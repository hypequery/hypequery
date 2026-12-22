import { z } from "zod";
import { authorizeVersionRequest } from "@/lib/deployments/version-request";
import { listProjectVersions } from "@/lib/deployments/version-service";
import { noStoreJson as json } from "@/lib/deployments/activation-response";
export const dynamic = "force-dynamic";
const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100),
  before: z.coerce.number().int().positive().max(2147483647).optional(),
});
export async function GET(request: Request) {
  const auth = await authorizeVersionRequest(request, false);
  if (auth.response) return auth.response;
  const query = new URL(request.url).searchParams;
  const parsed = querySchema.safeParse({
    limit: query.get("limit") ?? 50,
    before: query.get("before") ?? undefined,
  });
  if (!parsed.success) return json({ error: "Enter valid version pagination details." }, 400);
  return json(await listProjectVersions(auth.target, parsed.data.limit, parsed.data.before), 200);
}
