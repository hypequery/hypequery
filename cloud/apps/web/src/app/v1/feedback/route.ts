import { handleOperationRequest } from "@/lib/operations/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The one operation outside `/v1/org` and `/v1/projects`. */
export function POST(request: Request) {
  return handleOperationRequest(request, ["feedback"]);
}
