import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SigningKeyTokenShape } from "@/lib/customer-access/client";
import { KEY_SECRET_NAMES } from "./keys-model";

/** A key just created, with the secret only this answer holds. */
export type Created =
  | { type: "api"; secret: string; request: string | null; scopedNote: string | null }
  | { type: "deploy"; secret: string }
  | { type: "signing"; secret: string; kid: string; shape: SigningKeyTokenShape };

const COPY_TITLES: Readonly<Record<Created["type"], string>> = {
  api: "Copy your API key",
  deploy: "Copy your deploy key",
  signing: "Copy your signing key",
};

/** Shows a new key's secret once, with what to do with it. */
export function CreatedKey({
  created,
  name,
  onDone,
}: {
  created: Created;
  name: string;
  onDone: () => void;
}) {
  const secretName = KEY_SECRET_NAMES[created.type];
  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{COPY_TITLES[created.type]}</DialogTitle>
        <DialogDescription>
          {name} is ready. hypequery can&apos;t show this secret again.
        </DialogDescription>
      </DialogHeader>
      <CopyableCodeBlock
        label={
          created.type === "signing" ? `${secretName} (private key ${created.kid})` : secretName
        }
        code={created.secret}
        language="plain"
        wrap
      />
      <Callout variant="warning">
        Store it as <code className="font-mono">{secretName}</code> in your server&apos;s secrets.
        Never put it in browser code or a public environment variable.
      </Callout>
      {created.type === "api" && created.request ? (
        <div className="space-y-1.5">
          <CopyableCodeBlock label="Try it" code={created.request} />
          {created.scopedNote ? (
            <p className="text-base text-muted-foreground">{created.scopedNote}</p>
          ) : null}
        </div>
      ) : null}
      {created.type === "signing" ? (
        <p className="text-base text-muted-foreground">
          Sign tokens with <code className="font-mono">mintAgentToken</code>, or yourself: header{" "}
          <code className="font-mono">kid</code> {created.kid} and{" "}
          <code className="font-mono">EdDSA</code>, audience{" "}
          <code className="font-mono">{created.shape.audience}</code>, claims{" "}
          <code className="font-mono">{created.shape.claims.subject}</code>,{" "}
          <code className="font-mono">{created.shape.claims.tenant}</code>,{" "}
          <code className="font-mono">{created.shape.claims.permissionSet}</code> and optionally{" "}
          <code className="font-mono">{created.shape.claims.constraints}</code>, for at most{" "}
          {created.shape.maxLifetimeSeconds / 60} minutes.
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
