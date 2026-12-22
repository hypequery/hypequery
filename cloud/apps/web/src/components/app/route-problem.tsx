import type { ReactNode } from "react";

/**
 * The page shown in place of one that could not be drawn: not found, or an
 * error. Plain enough to sit inside the workspace or fill the window.
 */
export function RouteProblem({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
      <div className="w-full max-w-[440px] space-y-4">
        <h1 className="text-2xl font-medium leading-tight tracking-[-0.02em]">{title}</h1>
        <div className="space-y-2 text-base leading-relaxed text-muted-foreground">{children}</div>
        <div className="flex flex-wrap gap-2 pt-2">{actions}</div>
      </div>
    </main>
  );
}
