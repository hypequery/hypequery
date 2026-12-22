import { NextResponse } from "next/server";

import { isWorkspaceSlugAvailable } from "@/lib/onboarding/workspace";
import { WORKSPACE_SLUG_TAKEN, workspaceSlugProblem } from "@/lib/onboarding/workspace-slug";
import { getOrganizationContext, getRequestSession } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/** The setup step's live check: `{ available, error? }` for `?slug=`. */
export async function GET(request: Request) {
  const session = await getRequestSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401, headers: noStore });
  }

  const slug = new URL(request.url).searchParams.get("slug") ?? "";
  const problem = workspaceSlugProblem(slug);
  if (problem) {
    return NextResponse.json({ available: false, error: problem }, { headers: noStore });
  }

  const context = await getOrganizationContext(request.headers);
  const available = await isWorkspaceSlugAvailable(slug, context?.organization.id);
  return NextResponse.json(available ? { available } : { available, error: WORKSPACE_SLUG_TAKEN }, {
    headers: noStore,
  });
}
