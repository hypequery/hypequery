import Link from "next/link";
import { RiInformationLine as Info } from "@remixicon/react";
import { SetupBanner } from "./setup-banner";

const LINK =
  "whitespace-nowrap underline decoration-border-strong underline-offset-4 hover:text-foreground";

/**
 * Said before the setup questions rather than after them: on an instance with
 * no AI key the assistant can't write the draft they lead to. A model can
 * still be built from the tables by hand, or deployed from code.
 */
export function AssistantUnavailableBanner({
  message,
  modelHref,
}: {
  message: string;
  /** The Data Model page on this draft, unless the member is already there. */
  modelHref?: string;
}) {
  return (
    <SetupBanner
      label="Assistant unavailable"
      icon={<Info aria-hidden className="size-4 shrink-0 text-text-dim" />}
      title={message}
    >
      Without it,{" "}
      {modelHref ? (
        <Link href={modelHref} className={LINK}>
          add datasets by hand
        </Link>
      ) : (
        "add datasets by hand below"
      )}{" "}
      or{" "}
      <Link href="/onboarding/datasets" className={LINK}>
        deploy a model from code
      </Link>
      .
    </SetupBanner>
  );
}
