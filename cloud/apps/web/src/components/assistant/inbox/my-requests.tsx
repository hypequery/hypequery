import type { MyMetricRequest } from "@/lib/assistant/metric-requests";

/** Where an Analyst's request stands: waiting, or the team's reply from its Inbox. */
export function requestLine(request: Pick<MyMetricRequest, "resolution">) {
  switch (request.resolution) {
    case "drafted":
      return "Reviewed by your team: done";
    case "dismissed":
      return "Reviewed by your team: won't do";
    default:
      return "Waiting for your team";
  }
}

/**
 * An Analyst's recent metric requests on their new Production chat, each with
 * the team's reply, briefly. Renders nothing when they have none.
 */
export function MyRequests({ requests }: { requests: readonly MyMetricRequest[] }) {
  if (!requests.length) return null;
  return (
    <section aria-label="Your requests" className="space-y-1.5 text-base">
      <h2 className="text-sm font-medium text-muted-foreground">Your requests</h2>
      <ul className="space-y-1">
        {requests.map((request) => (
          <li key={request.id} className="flex flex-wrap gap-x-2">
            <span className="min-w-0 break-words">{request.request}</span>
            <span className="text-sm text-muted-foreground">{requestLine(request)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
