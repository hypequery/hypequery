"use client";

import { CopyButton } from "@/components/ui/copy-button";

export function IssuedCredential({ token, secretName }: { token: string; secretName: string }) {
  return (
    <div className="animate-fade-slide-in bg-accent-soft px-3.5 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-base font-medium text-foreground">Copy this credential now</p>
          <p className="mt-0.5 text-base text-muted-foreground">It will not be shown again.</p>
        </div>
        <CopyButton value={token} />
      </div>
      <code className="mt-3 block overflow-x-auto whitespace-nowrap bg-bg-code px-3 py-3 font-code text-base text-[var(--code-text)]">
        {token}
      </code>
      <p className="mt-2 text-base leading-relaxed text-text-dim">
        Store it as <code className="font-mono text-foreground">{secretName}</code> in a server-side
        secret manager. Never expose it in browser code or a public environment variable.
      </p>
    </div>
  );
}
