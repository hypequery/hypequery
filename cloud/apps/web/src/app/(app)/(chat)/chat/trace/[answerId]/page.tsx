import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { TracePage } from "@/components/assistant/trace/trace-page";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";

const ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * An answer's trace at its own address (Level 3): the same view as
 * the pane, with no chat beside it, linked from a correction request, the
 * Corrections list or Logs. Records are as private as threads: the read
 * route answers only the chat's own member, so anyone else sees "not found".
 */
export default async function AnswerTracePage({
  params,
}: {
  params: Promise<{ answerId: string }>;
}) {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect("/login");
  if (!can(context.membership.role, "chat:ask")) return <WorkspaceAccessNotice />;
  const { answerId } = await params;
  if (!ID.test(answerId))
    return (
      <p role="status" className="p-6 text-base text-muted-foreground">
        Trace not found.
      </p>
    );
  return <TracePage answerId={answerId} />;
}
