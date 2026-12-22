import type { ReactNode } from "react";
import Link from "next/link";
import { RiArrowLeftLine as ArrowLeft } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const BACK =
  "h-10 gap-1.5 rounded-md px-0 text-base text-text-dim hover:bg-transparent hover:text-foreground";

/**
 * The one back control on onboarding screens, always at the left of the
 * footer (`OnboardingActions`): a button, or a link with `href`.
 */
export function OnboardingBackButton(
  props: { disabled?: boolean } & ({ onClick: () => void } | { href: string }),
) {
  const content = (
    <>
      <ArrowLeft aria-hidden />
      Back
    </>
  );
  if ("href" in props) {
    return (
      <Button asChild variant="ghost" size="default" data-onboarding-back="" className={BACK}>
        <Link href={props.href}>{content}</Link>
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="default"
      onClick={props.onClick}
      disabled={props.disabled}
      data-onboarding-back=""
      className={BACK}
    >
      {content}
    </Button>
  );
}

/**
 * An onboarding screen's footer: back at the left (or nothing), the actions
 * at the right, the primary last.
 */
export function OnboardingActions({
  back,
  children,
  className,
}: {
  back?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3 pt-2", className)}>
      {back ?? <span />}
      {children ? <div className="flex items-center gap-2">{children}</div> : null}
    </div>
  );
}
