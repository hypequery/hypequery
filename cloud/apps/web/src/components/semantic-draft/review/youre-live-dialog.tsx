"use client";
import { useState } from "react";
import {
  RiCodeSSlashLine as Code,
  RiPlugLine as Plug,
  RiChat3Line as Chat,
  RiShieldUserLine as Shield,
} from "@remixicon/react";
import { ChoiceButton } from "@/components/ui/choice-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CONNECT_METHOD_DOCS } from "@/components/app/connection-target";

/**
 * The first publication's moment: the model is live, and ways to use it.
 * Chatting closes this over the chat; MCP and React open their Connect pages.
 */
export function YoureLiveDialog({
  canConnect,
  onChat,
}: {
  /** The viewer can see how to connect (the API origin is visible to them). */
  canConnect: boolean;
  /** Null when the assistant can't answer (the instance has no AI key): chat isn't offered. */
  onChat: (() => void) | null;
}) {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>You&apos;re live</DialogTitle>
          <DialogDescription>
            Your model is published. Your API, MCP and AI agents can use it now; changes from here
            happen in drafts.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {onChat ? (
            <ChoiceButton
              icon={Chat}
              title="Chat to your data"
              description="Ask a question here; answers run on your live model."
              onClick={() => {
                close();
                onChat();
              }}
            />
          ) : null}
          {canConnect ? (
            <>
              <ChoiceButton
                icon={Plug}
                title="Connect via MCP"
                description="Claude, Cursor or any MCP client, signed in with your hypequery account."
                href={CONNECT_METHOD_DOCS.mcp}
                external
              />
              <ChoiceButton
                icon={Code}
                title="Connect in React"
                description="Typed hooks on your model in your own app."
                href={CONNECT_METHOD_DOCS.react}
                external
              />
            </>
          ) : null}
          {/* The chat path's way into Customer access, which settings also hosts. */}
          <ChoiceButton
            icon={Shield}
            title="Set up customer access"
            description="Make each of your customers' users see only that customer's rows."
            href="/settings/customers/setup"
            onClick={close}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
