import type { ComponentProps, ReactNode } from "react";
import { CardDescription } from "@/components/ui/card";
import { InfoTip } from "@/components/ui/info-tip";
import { cn } from "@/lib/utils";

/** A page's content: the full width of the pane; long forms set their own reading width. */
export function PageContent({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("w-full space-y-6 px-6 py-5", className)} {...props} />;
}

/**
 * A page's own title, for a page of several sections (the first section's
 * title names a one-section page).
 */
export function PageHeader({
  title,
  info,
  description,
  actions,
}: {
  title: string;
  /** The longer explanation, behind an info icon beside the title. */
  info?: ReactNode;
  /** One short line in view; anything longer belongs in `info`. */
  description?: ReactNode;
  /** Beside the title, at the right: e.g. links to the docs. */
  actions?: ReactNode;
}) {
  return (
    <header className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <h1 className="text-xl font-semibold text-foreground">{title}</h1>
          {info ? <InfoTip about={title.toLowerCase()}>{info}</InfoTip> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-4">{actions}</div> : null}
      </div>
      {description ? (
        <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
    </header>
  );
}

/**
 * The type hierarchy: a page's title is 18px (`text-xl`), a section or
 * sub-title 16px (`text-lg`), body text 14px (`text-base`).
 */
export function SectionHeading({
  id,
  title,
  info,
  description,
  actions,
  size = "section",
}: {
  id?: string;
  title: string;
  /** The longer explanation, behind an info icon beside the title. */
  info?: ReactNode;
  /** One short line in view; anything longer belongs in `info`. */
  description?: ReactNode;
  actions?: ReactNode;
  /** "page" when it names the page (a one-section page's only section). */
  size?: "page" | "section";
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
      {/* basis-56: on narrow screens the actions wrap below instead of squeezing the title. */}
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex items-center gap-1.5">
          <h2
            id={id}
            className={cn("font-semibold text-foreground", size === "page" ? "text-xl" : "text-lg")}
          >
            {title}
          </h2>
          {info ? <InfoTip about={title.toLowerCase()}>{info}</InfoTip> : null}
        </div>
        {description ? (
          <CardDescription className="mt-1 text-base leading-relaxed">
            {description}
          </CardDescription>
        ) : null}
      </div>
      {actions}
    </div>
  );
}

export function PageSection({
  id,
  title,
  info,
  description,
  actions,
  size = "page",
  children,
}: {
  id: string;
  title: string;
  /** The longer explanation, behind an info icon beside the title. */
  info?: ReactNode;
  /** One short line in view; anything longer belongs in `info`. */
  description?: ReactNode;
  actions?: ReactNode;
  /** "section" under a page's own PageHeader; by default the section names the page. */
  size?: "page" | "section";
  /** None when the heading says it all, e.g. a feature that's off with its button beside the title. */
  children?: ReactNode;
}) {
  // No card: the section sits on the page, set apart from the one before by a rule.
  return (
    <section
      aria-labelledby={id}
      className="space-y-4 border-t border-border pt-6 first:border-t-0 first:pt-0"
    >
      <SectionHeading
        id={id}
        title={title}
        info={info}
        description={description}
        actions={actions}
        size={size}
      />
      {children ? <div>{children}</div> : null}
    </section>
  );
}

export function SectionRow({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("flex flex-wrap items-center gap-3 py-3 text-base", className)} {...props} />
  );
}

export function InlineNotice({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      role="status"
      className={cn("rounded-lg border border-border bg-border/20 px-4 py-3 text-base", className)}
      {...props}
    />
  );
}
