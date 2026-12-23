"use client";

import { useEffect, useState, type ReactNode } from "react";
import { RiCloseLine as Revoke, RiTerminalBoxLine as Terminal } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";

/**
 * The CLIs signed in as the member, compact enough for the account menu, each
 * with a way to sign it out. Loads when the menu opens, and shows nothing
 * (not even its divider) when no CLI is signed in.
 */

type CliSignIn = {
  id: string;
  label: string;
  tokenPrefix: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
};

const ago = (value: string | Date | null) => {
  if (!value) return "never used";
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 2) return "active now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
};

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="px-2 py-1.5">
      <p className="mb-1 text-xs font-medium text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function Row({
  icon,
  title,
  detail,
  action,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 py-1 text-base">
      <span className="text-muted-foreground [&_svg]:size-3.5">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-foreground">{title}</p>
        <p className="truncate text-xs text-muted-foreground">{detail}</p>
      </div>
      {action}
    </div>
  );
}

export function AccountPanel({ cli }: { readonly cli: boolean }) {
  const [tokens, setTokens] = useState<CliSignIn[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!cli) return;
    let active = true;
    void fetch("/v1/org/management-tokens", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { tokens: [] }))
      .catch(() => ({ tokens: [] }))
      .then((result: { tokens?: CliSignIn[] }) => {
        if (!active) return;
        const now = Date.now();
        setTokens(
          (result.tokens ?? []).filter(
            (token) => !token.revokedAt && new Date(token.expiresAt).getTime() > now,
          ),
        );
      });
    return () => {
      active = false;
    };
  }, [cli]);

  const revokeCli = async (token: CliSignIn) => {
    setBusy(token.id);
    setMessage(null);
    const ok = await fetch(
      `/v1/org/management-tokens/${encodeURIComponent(token.id)}?confirm=true`,
      { method: "DELETE" },
    )
      .then((response) => response.ok)
      .catch(() => false);
    setBusy(null);
    if (ok) setTokens((all) => all?.filter((item) => item.id !== token.id) ?? null);
    else setMessage("Could not sign that CLI out.");
  };

  // Only when a CLI is signed in: an empty section would just be a hint.
  if (!cli || (!tokens?.length && !message)) return null;
  return (
    <div aria-label="Your CLI sign-ins" role="group" className="text-base">
      {tokens?.length ? (
        <Group title="CLI">
          <div className="max-h-28 overflow-y-auto">
            {tokens.map((token) => (
              <Row
                key={token.id}
                icon={<Terminal aria-hidden />}
                title={token.label}
                detail={`${token.tokenPrefix} · ${ago(token.lastUsedAt)}`}
                action={
                  <IconButton
                    type="button"
                    variant="ghost"
                    tooltip={`Sign out ${token.label}`}
                    className="size-6 text-muted-foreground [&_svg]:size-3.5"
                    loading={busy === token.id}
                    onClick={() => void revokeCli(token)}
                  >
                    <Revoke aria-hidden />
                  </IconButton>
                }
              />
            ))}
          </div>
        </Group>
      ) : null}
      {message ? <ErrorNotice message={message} className="px-2 pb-1" /> : null}
      <div role="separator" className="-mx-1 my-1 h-px bg-border" />
    </div>
  );
}
