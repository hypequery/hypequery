"use client";

import Link from "next/link";
import {
  RiArrowRightUpLine as ArrowUpRight,
  RiKey2Line as KeyRound,
  RiCodeSSlashLine as Code,
  RiPlugLine as PlugZap,
  RiShieldUserLine as Shield,
  RiSparkling2Line as Sparkles,
  RiFileCodeLine as FileCode,
  RiChat3Line as ChatIcon,
  RiTerminalBoxLine as Terminal,
} from "@remixicon/react";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChoiceButton } from "@/components/ui/choice-button";
import { SplitCopyButton } from "@/components/ui/split-copy-button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useAppOrigin } from "@/lib/client/browser-state";
import {
  CONNECT_METHODS,
  CONNECT_METHOD_DOCS,
  CONNECT_METHOD_NAMES,
  connectGuideLine,
  connectPrompts,
  connectUrls,
  type ConnectContext,
  type ConnectionDraft,
  type ConnectMethod,
} from "./connection-target";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import type { ConnectAccessMode } from "@/lib/connect/react-setup";

/**
 * One address to copy, as a connection string reads in the best tools: what
 * it's called, what it's for, how to sign in, and the step it needs first.
 */
function Endpoint({
  name,
  use,
  value,
  auth,
  action,
}: {
  name: string;
  /** Who calls it, e.g. "Your app or server". */
  use: string;
  value: string;
  /** How a caller signs in. */
  auth: string;
  /** The step it needs before it works, e.g. a key to create. */
  action?: ReactNode;
}) {
  return (
    <div role="group" aria-label={name} className="min-w-0 space-y-1.5 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-base font-medium text-foreground">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{use}</span>
      </div>
      {/* A draft's URL is long: it wraps, so all of it can be read and the dialog keeps its width. */}
      <div className="flex items-start gap-1 rounded-md bg-muted/60 py-0.5 pr-0.5 pl-2.5">
        <code
          data-slot="connect-url"
          className="min-w-0 flex-1 py-1.5 font-mono text-base break-all text-foreground select-all"
        >
          {value}
        </code>
        <CopyButton value={value} label={`Copy the ${name} URL`} iconOnly className="size-7" />
      </div>
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        <KeyRound aria-hidden className="size-3 shrink-0" />
        {auth}
        {action ? (
          <>
            <span aria-hidden>·</span>
            {action}
          </>
        ) : null}
      </p>
    </div>
  );
}

/** The prompt, ready to run: `claude '<prompt>'` in a terminal. */
export function claudeCodeCommand(prompt: string) {
  return `claude '${prompt.replaceAll("'", `'\\''`)}'`;
}

/** Where a prompt can open pre-filled, in a new window: nothing runs until you send it. */
export function promptLinks(prompt: string) {
  const text = encodeURIComponent(prompt);
  return [
    { label: "Claude", href: `https://claude.ai/new?q=${text}` },
    { label: "ChatGPT", href: `https://chatgpt.com/?q=${text}` },
    { label: "Cursor", href: `https://cursor.com/link/prompt?text=${text}` },
  ];
}

const CONNECT_ICONS: Record<ConnectMethod, typeof Code> = {
  react: Code,
  mcp: PlugZap,
  rest: Terminal,
  python: FileCode,
  "ai-sdk": Sparkles,
  chat: ChatIcon,
};

export function ConnectDialog({
  target,
  customerOrigin,
  draft,
  disabled = false,
  accessMode = null,
  accessDone = null,
  canApproveMcp = false,
  canManageKeys = false,
  memberMcp,
}: {
  target?: ProvisionedDeploymentTarget;
  /** The project's customer origin, from the server's configuration. */
  customerOrigin: string;
  draft?: ConnectionDraft;
  disabled?: boolean;
  /** How the app identifies signed-in users, from Customer access. */
  accessMode?: ConnectAccessMode;
  /** Whether Customer access is done for the live release; null when unknown. */
  accessDone?: boolean | null;
  /** The viewer may approve an MCP client's OAuth sign-in on one project's URL (Admins only). */
  canApproveMcp?: boolean;
  /** The member connector's URL; this origin's `/mcp` when absent. */
  memberMcp?: string;
  /** The viewer can create API keys (Settings › Keys); others ask an Admin. */
  canManageKeys?: boolean;
}) {
  const origin = useAppOrigin();
  if (!target) return null;
  if (disabled)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} aria-label="Connect" aria-disabled="true">
            <Button variant="outline" size="sm" disabled className="gap-1.5">
              <PlugZap className="size-3.5" />
              <span className="hidden sm:inline">Connect</span>
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>Publish your first version to enable Connect.</TooltipContent>
      </Tooltip>
    );

  const context: ConnectContext = {
    target,
    origin,
    customerOrigin,
    draft,
    accessMode,
    canApproveMcp,
    memberMcp,
  };
  const urls = connectUrls(context);
  const { modelHref } = urls;
  const prompts = connectPrompts(context, urls);
  const onDraft = Boolean(draft);
  const keyAction = canManageKeys ? (
    <DialogClose asChild>
      <Link
        href="/settings/keys"
        className="font-medium text-foreground underline-offset-2 hover:underline"
      >
        Create a key
      </Link>
    </DialogClose>
  ) : (
    <span>Ask an Admin for one</span>
  );

  return (
    <Dialog>
      <DialogTrigger asChild>
        {/* Icon-only on phones, so the project and draft names keep their room. */}
        <Button type="button" variant="outline" size="sm" className="gap-1.5" aria-label="Connect">
          <PlugZap className="size-3.5" />
          <span className="hidden sm:inline">Connect</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100vh-2rem)] max-w-xl overflow-y-auto overflow-x-hidden"
        // The dialog itself takes focus, not the first copy button, whose tooltip would
        // pop up on open. Tab still reaches every control from here.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{draft ? "Connect to draft" : "Connect to hypequery"}</DialogTitle>
          <DialogDescription>
            {draft
              ? `Use ${target.project.name} / ${draft.name ?? "selected draft"} in your app or tools. Only its saved revisions are served.`
              : `Use ${target.project.name} in your app or tools.${target.project.currentRevision ? "" : " Nothing is live yet."}`}
          </DialogDescription>
        </DialogHeader>

        <section aria-labelledby="connect-endpoints" className="min-w-0 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h3 id="connect-endpoints" className="text-base font-medium text-muted-foreground">
              Endpoints
            </h3>
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {draft ? `Draft · ${draft.name ?? "selected draft"}` : "Production"}
            </span>
          </div>
          <div className="min-w-0 divide-y divide-border rounded-lg border border-border">
            <Endpoint
              name="REST API"
              use="Your app or server"
              value={urls.api}
              auth={urls.apiAuth}
              action={keyAction}
            />
            <Endpoint
              name="MCP server"
              use="For your team, in Claude, Cursor and other AI tools"
              value={urls.mcp}
              auth={urls.mcpAuth}
              {...(onDraft && !canApproveMcp ? { action: keyAction } : {})}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {onDraft
              ? "These serve the draft's last saved revision, never Production. Use them to try a change before it's published."
              : "These always serve what's published. Each dataset is a path under the REST API: Browse the API lists them."}
          </p>
        </section>

        {/* The guides are for going live; a draft is for trying a change at these two URLs. */}
        {draft ? null : (
          <section aria-labelledby="connect-guides" className="min-w-0 space-y-2">
            <h3 id="connect-guides" className="text-base font-medium text-muted-foreground">
              Guides
            </h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {CONNECT_METHODS.map((method) => (
                <ChoiceButton
                  key={method}
                  compact
                  icon={CONNECT_ICONS[method]}
                  title={CONNECT_METHOD_NAMES[method]}
                  description={connectGuideLine(method, accessMode)}
                  // Each guide is in the docs on hypequery.com, opened in a new window.
                  href={CONNECT_METHOD_DOCS[method]}
                  external
                />
              ))}
            </div>
            {accessDone === false ? (
              <DialogClose asChild>
                <ChoiceButton
                  icon={Shield}
                  title="Set up customer access"
                  description="Before your customers' users query it, so each sees only their own rows. Or mark it for your team only."
                  href="/settings/customers/setup"
                />
              </DialogClose>
            ) : null}
          </section>
        )}
        <div className="-mx-6 -mb-6 flex flex-wrap items-center justify-between gap-3 border-t border-border px-6 py-3">
          <DialogClose asChild>
            <Button asChild variant="link" size="sm" className="h-auto gap-1 px-0 text-base">
              <Link href={modelHref}>
                {draft ? "View the draft" : "Browse the API"} <ArrowUpRight className="size-3" />
              </Link>
            </Button>
          </DialogClose>
          <SplitCopyButton
            value={prompts.default}
            label="Copy for your agent"
            options={[
              ...prompts.options,
              { label: "As a Claude Code command", value: claudeCodeCommand(prompts.default) },
            ]}
            optionsLabel="Copy a prompt"
            menuLabel="More ways to give your agent this prompt"
            linksLabel="Open the prompt in"
            links={promptLinks(prompts.default)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
