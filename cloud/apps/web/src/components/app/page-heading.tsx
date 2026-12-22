import type { ReactNode } from "react";

/** The app's page title; onboarding's steps use it too, so they can't drift apart. */
export const PAGE_TITLE = "text-2xl font-semibold tracking-[-0.02em] text-foreground";
/** The line under a page title. */
export const PAGE_DESCRIPTION = "max-w-xl text-base leading-relaxed text-muted-foreground";

export function PageHeading({
  eyebrow,
  title,
  description,
  aside,
}: {
  eyebrow?: ReactNode;
  title: string;
  description?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 flex-col justify-between gap-3 sm:flex-row sm:items-center">
      <div>
        {eyebrow ? <p className="text-base text-text-dim">{eyebrow}</p> : null}
        <h1 className={`${eyebrow ? "mt-1 " : ""}${PAGE_TITLE}`}>{title}</h1>
        {description ? <div className={`mt-1 ${PAGE_DESCRIPTION}`}>{description}</div> : null}
      </div>
      {aside}
    </div>
  );
}
