import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { can } from "@/lib/organizations/capabilities";
import { onboardingEventSchema } from "@/lib/onboarding/events";
import { recordOnboardingEvent } from "@/lib/onboarding/store";

export async function POST(request: Request) {
  const reply = (status: number) =>
    new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });
  if (!isSameOriginRequest(request)) return reply(403);
  const context = await getOrganizationRequestContext(request);
  if (!context) return reply(401);
  if (!can(context.membership.role, "deployment:publish")) return reply(403);
  // Fixed, small payload only. Org and timestamps always come from the server.
  const body = await request.text();
  if (body.length > 256) return reply(400);
  let parsed;
  try {
    parsed = onboardingEventSchema.safeParse(JSON.parse(body));
  } catch {
    return reply(400);
  }
  if (!parsed.success) return reply(400);
  await recordOnboardingEvent(context.organization.id, parsed.data);
  return reply(204);
}
