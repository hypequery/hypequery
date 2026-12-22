import { AuthNotice } from "@/components/auth/auth-notice";
import { AcceptInvitation } from "@/components/auth/accept-invitation";

export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams: Promise<{ invitationId?: string }>;
}) {
  const { invitationId } = await searchParams;

  if (!invitationId) {
    return (
      <AuthNotice
        title="Invitation not found"
        description="This invitation link is incomplete. Ask the organisation owner to send a new one."
      />
    );
  }

  return <AcceptInvitation invitationId={invitationId} />;
}
