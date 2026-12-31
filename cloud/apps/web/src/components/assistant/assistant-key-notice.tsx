import Link from "next/link";
import { Callout } from "@/components/ui/callout";

/**
 * Above a chat's composer when the instance has no AI key, so a member reads it
 * before writing a question rather than after sending one.
 */
export function AssistantKeyNotice({
  message,
  canFix = true,
  modelHref,
}: {
  /** What is missing, naming the setting to change. */
  message: string;
  /** False for members who only ask questions: they are told who to ask instead. */
  canFix?: boolean;
  /** Where the model can be edited without the assistant. */
  modelHref?: string;
}) {
  return (
    <Callout variant="warning" aria-label="Assistant unavailable">
      <p className="font-medium">Chat isn&apos;t available yet</p>
      <p className="mt-1">
        {canFix ? message : "The AI assistant isn't set up. Ask an admin to add its API key."}
        {modelHref ? (
          <>
            {" "}
            You can still{" "}
            <Link href={modelHref} className="font-medium underline underline-offset-2">
              edit the data model by hand
            </Link>
            .
          </>
        ) : null}
      </p>
    </Callout>
  );
}
