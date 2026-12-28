import type { ReactNode } from "react";
import Link from "next/link";
import { RiArrowLeftLine as ArrowLeft } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ONBOARDING_PRIMARY } from "./onboarding-styles";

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

/**
 * A step's way forward: `label` leads to `href` once the step is `ready`;
 * until then it waits, disabled, beside a link that skips setup.
 */
export function OnboardingNext({
  label,
  href,
  ready,
}: {
  label: string;
  href: string;
  ready: boolean;
}) {
  const content = (
    <>
      {label}
      <span aria-hidden>→</span>
    </>
  );
  if (ready)
    return (
      <Button asChild className={ONBOARDING_PRIMARY}>
        <Link href={href}>{content}</Link>
      </Button>
    );
  return (
    <div className="flex items-center gap-4">
      <Link
        href="/datasets"
        className="font-mono text-base uppercase tracking-[0.08em] text-text-dim underline decoration-border-strong underline-offset-4 transition hover:text-foreground"
      >
        Skip for now
      </Link>
      <Button type="button" disabled className={ONBOARDING_PRIMARY}>
        {content}
      </Button>
    </div>
  );
}
