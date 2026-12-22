import { handleDashboardsRequest, type DashboardCaller } from "@/lib/dashboards/handler";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path?: string[] }> };

/** The signed-in member and the project they are working in. */
async function authorize(request: Request): Promise<DashboardCaller | null> {
  const context = await getOrganizationRequestContext(request);
  if (!context) return null;
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return null;
  return {
    userId: context.session.user.id,
    role: context.membership.role,
    scope: { projectId: target.project.id },
    target: target.target,
  };
}

async function handle(request: Request, { params }: Context) {
  try {
    return await handleDashboardsRequest(request, (await params).path ?? [], { authorize });
  } catch (error) {
    console.error("Dashboard request failed.", error);
    return Response.json(
      { error: "Something went wrong with dashboards." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
