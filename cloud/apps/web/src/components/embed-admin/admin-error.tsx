import type { ReactNode } from "react";
import { ErrorNotice } from "@/components/ui/error-notice";

/** A failure in customer settings: the shared error notice, with an action beside it when there is one. */
export function AdminError({ message, action }: { message: string | null; action?: ReactNode }) {
  if (!message) return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      <ErrorNotice message={message} className="min-w-0 flex-1" />
      {action}
    </div>
  );
}
