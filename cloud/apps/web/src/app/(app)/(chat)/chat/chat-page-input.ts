import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";

/** Who opened the chat page, on which project. */
export type ChatPageInput = {
  readonly target: ProvisionedDeploymentTarget;
  readonly role: string;
  readonly userId: string;
};

/** What the address opens on Production: a chat, and a dashboard or an answer's trace beside it. */
export type ChatBeside = {
  readonly threadId: string | null;
  readonly dashboardId: string | null;
  readonly traceId: string | null;
};
