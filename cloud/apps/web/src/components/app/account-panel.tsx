"use client";

import type { ReactNode } from "react";
import { RiCloseLine as Revoke, RiTerminalBoxLine as Terminal } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { requestJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import { timeAgo } from "@/lib/text/date";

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

const TOKENS = "/v1/org/management-tokens";

/** The sign-ins that still work. */
async function readSignIns() {
  const { tokens } = await requestJson<{ tokens: CliSignIn[] }>(TOKENS);
  return tokens.filter(
    (token) => !token.revokedAt && new Date(token.expiresAt).getTime() > Date.now(),
  );
}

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
  // A list that can't be read shows nothing, like an empty one: the menu has other work.
  const { data: tokens, setData: setTokens } = useLoaded(readSignIns, { enabled: cli });
  const revoking = useAsyncAction();

  const revokeCli = (token: CliSignIn) =>
    revoking.run(
      async () => {
        await requestJson(
          `${TOKENS}/${encodeURIComponent(token.id)}?confirm=true`,
          { method: "DELETE" },
          { fallback: "Could not sign that CLI out." },
        );
        setTokens((all) => all?.filter((item) => item.id !== token.id));
      },
      { key: token.id },
    );

  // Only when a CLI is signed in: an empty section would just be a hint.
  if (!cli || (!tokens?.length && !revoking.error)) return null;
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
                detail={`${token.tokenPrefix} · ${token.lastUsedAt ? timeAgo(token.lastUsedAt) : "Never used"}`}
                action={
                  <IconButton
                    type="button"
                    variant="ghost"
                    tooltip={`Sign out ${token.label}`}
                    className="size-6 text-muted-foreground [&_svg]:size-3.5"
                    loading={revoking.isRunning(token.id)}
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
      {revoking.error ? <ErrorNotice message={revoking.error} className="px-2 pb-1" /> : null}
      <div role="separator" className="-mx-1 my-1 h-px bg-border" />
    </div>
  );
}
