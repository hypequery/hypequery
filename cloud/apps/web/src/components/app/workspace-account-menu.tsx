"use client";
import { useState } from "react";
import {
  RiDownload2Line as Download,
  RiExternalLinkLine as ExternalLink,
  RiLogoutBoxRLine as LogOut,
} from "@remixicon/react";
import { IconButton, Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { resetAnalytics } from "@/lib/analytics/browser";
import { AccountPanel } from "./account-panel";
import { ThemeMenu } from "./theme-menu";
import { authClient } from "@/lib/client/auth-client";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { AvailableUpdate } from "@/lib/self-hosted/update-check";

/**
 * The account menu: the CLIs signed in as the member, the colour theme, and
 * sign out. On a self-hosted instance an Admin also sees when a newer release
 * is out, with a dot on the button.
 */
export function WorkspaceAccountMenu({
  userEmail,
  cli = false,
  hostedOffer,
  update,
}: {
  userEmail: string;
  /** Lists CLI sign-ins, for roles that may sign the CLI in. */
  cli?: boolean;
  /** On a self-hosted instance: where to ask us to host it. */
  hostedOffer?: string;
  /** On a self-hosted instance, for Admins: a newer release. */
  update?: AvailableUpdate;
}) {
  const label = update ? "Open account menu (update available)" : "Open account menu";
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signOut = async () => {
    setSigningOut(true);
    setError(null);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error(result.error.message ?? "Sign out failed.");
      resetAnalytics();
      window.location.assign("/login");
    } catch {
      setError("Could not sign out. Try again.");
      setSigningOut(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghost"
          tooltip={label}
          aria-label={label}
          className="relative size-8 rounded-full border border-border bg-bg-alt text-base font-semibold"
        >
          {userEmail.trim()[0]?.toUpperCase() || "U"}
          {update ? (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-bg bg-primary"
            />
          ) : null}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-72 p-1">
        <div role="menu" aria-label="Account">
          <p className="truncate px-2 pt-1.5 pb-2 text-base font-medium text-foreground">
            {userEmail}
          </p>
          <div role="separator" className="-mx-1 mb-1 h-px bg-border" />
          {/* Mounted while open, so it reads CLI sign-ins only when looked at. It draws its own divider. */}
          {open ? <AccountPanel cli={cli} /> : null}
          <ThemeMenu />
          <div role="separator" className="-mx-1 my-1 h-px bg-border" />
          {error ? <ErrorNotice message={error} className="px-2 py-1" /> : null}
          {update ? (
            <Button
              asChild
              size="sm"
              variant="ghost"
              role="menuitem"
              className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-base font-normal [&_svg]:size-3.5"
            >
              <a href={update.notesUrl} target="_blank" rel="noreferrer">
                <Download />
                Update to {update.version}
              </a>
            </Button>
          ) : null}
          {hostedOffer ? (
            <Button
              asChild
              size="sm"
              variant="ghost"
              role="menuitem"
              className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-base font-normal [&_svg]:size-3.5"
            >
              <a href={hostedOffer} target="_blank" rel="noreferrer">
                <ExternalLink />
                Hosted hypequery
              </a>
            </Button>
          ) : null}
          <Button
            size="sm"
            type="button"
            variant="ghost"
            role="menuitem"
            className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-base font-normal [&_svg]:size-3.5"
            onClick={() => void signOut()}
            loading={signingOut}
            loadingText="Signing out…"
          >
            <LogOut />
            Sign out
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
