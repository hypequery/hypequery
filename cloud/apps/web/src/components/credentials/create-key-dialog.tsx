"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiSelect, type MultiSelectOption } from "@/components/ui/multi-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import type { KeyPolicy } from "@/lib/gateway-credentials/key-policy";
import { TENANT_ID } from "@/lib/id-patterns";
import { customerAccessApi, type SigningKeyTokenShape } from "@/lib/customer-access/client";
import { KeyAccessFields, NO_CLAIMS, type KeyClaims } from "./key-access-fields";
import { firstRequest, type KeyExample } from "./key-audience";
import { keysApi } from "./keys-api";
import {
  KEY_SECRET_NAMES,
  KEY_TYPE_DESCRIPTIONS,
  KEY_TYPE_LABELS,
  apiKeyRow,
  deployKeyRow,
  signingKeyRow,
  type KeyRow,
} from "./keys-model";
import { ErrorNotice } from "@/components/ui/error-notice";

export type CreatableKeyType = "api" | "deploy" | "signing";

const EXPIRY_DAYS = [7, 30, 90] as const;
type ExpiryDays = (typeof EXPIRY_DAYS)[number];

type Created =
  | { type: "api"; secret: string; request: string | null; scopedNote: string | null }
  | { type: "deploy"; secret: string }
  | { type: "signing"; secret: string; kid: string; shape: SigningKeyTokenShape };

function expiryLabel(days: number, now = Date.now()) {
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(now + days * 86_400_000));
  return `${days} days (${date})`;
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id?: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-base text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/**
 * One dialog for every key: pick what it's for, fill in what
 * that kind needs, and copy the secret once. API keys offer the roles and
 * scopes the active release asks for and preview what the key can call.
 */
export function CreateKeyDialog({
  open,
  onOpenChange,
  types,
  policy,
  example,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The kinds this member may create. */
  types: readonly CreatableKeyType[];
  policy: KeyPolicy | null;
  example: KeyExample | null;
  onCreated: (row: KeyRow) => void;
}) {
  const [type, setType] = useState<CreatableKeyType>(types[0] ?? "api");
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState<ExpiryDays>(90);
  const [customerMode, setCustomerMode] = useState<"any" | "specific">("any");
  const [customers, setCustomers] = useState<readonly string[]>([]);
  // The project's customers to pick from; any other ID (one not seen yet) can be typed in.
  const [knownCustomers, setKnownCustomers] = useState<readonly MultiSelectOption[]>([]);
  const [claims, setClaims] = useState<KeyClaims>(NO_CLAIMS);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  // Remounts the access fields, so their typed claims reset with the form.
  const [formKey, setFormKey] = useState(0);

  const reset = () => {
    setType(types[0] ?? "api");
    setName("");
    setExpiry(90);
    setCustomerMode("any");
    setCustomers([]);
    setClaims(NO_CLAIMS);
    setError(null);
    setCreated(null);
    setFormKey((current) => current + 1);
  };
  const close = (next: boolean) => {
    if (pending) return;
    onOpenChange(next);
    if (!next) reset();
  };

  useEffect(() => {
    if (!open || customerMode !== "specific") return;
    let active = true;
    customerAccessApi.customers().then(
      (list) => {
        if (active)
          setKnownCustomers(
            list.map((customer) => ({ value: customer.tenantKey, label: customer.displayName })),
          );
      },
      // Without access to Customers, IDs can still be typed in.
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [open, customerMode]);

  const customerList = customers;
  const customersInvalid =
    customerMode === "specific" &&
    (customerList.length === 0 ||
      customerList.length > 32 ||
      !customerList.every((customer) => TENANT_ID.test(customer)));

  async function submit() {
    const label = name.trim();
    if (!label) return setError("Name the key.");
    if (type === "api" && customersInvalid) {
      return setError("Choose up to 32 customers.");
    }
    setPending(true);
    setError(null);
    try {
      if (type === "api") {
        const tenantAuthority =
          customerMode === "specific"
            ? ({ kind: "bound", tenants: customerList } as const)
            : ({ kind: "trusted-server" } as const);
        const credential = await keysApi.createApiKey({
          label,
          roles: claims.roles,
          scopes: claims.scopes,
          tenantAuthority,
          expiresInDays: expiry,
        });
        onCreated(apiKeyRow({ ...credential, lastUsedAt: null, revokedAt: null }));
        const audience = customerMode === "specific" ? "customer" : "backend";
        setCreated({
          type: "api",
          secret: credential.token,
          request: example
            ? firstRequest(example, audience, customerList.join(", ") || null)
            : null,
          scopedNote:
            example?.scoped && audience === "backend"
              ? `${example.dataset} is customer-scoped: put the signed-in customer's ID in x-hypequery-tenant-id, after your server has checked who they are.`
              : null,
        });
      } else if (type === "deploy") {
        const credential = await keysApi.createDeployKey(label);
        onCreated(deployKeyRow({ ...credential, lastUsedAt: null, revokedAt: null }));
        setCreated({ type: "deploy", secret: credential.token });
      } else {
        const result = await keysApi.createSigningKey({
          label,
          roles: [...claims.roles],
          scopes: [...claims.scopes],
        });
        onCreated(signingKeyRow(result.key));
        setCreated({
          type: "signing",
          secret: result.privateKey,
          kid: result.key.kid,
          shape: {
            audience: result.audience,
            claims: result.claims,
            maxLifetimeSeconds: result.maxLifetimeSeconds,
          },
        });
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not create the key.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        {created ? (
          <CreatedKey created={created} name={name.trim()} onDone={() => close(false)} />
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>Create key</DialogTitle>
              <DialogDescription>
                You&apos;ll see the secret once, right after it&apos;s created.
              </DialogDescription>
            </DialogHeader>

            {types.length > 1 ? (
              <Field id="key-type" label="Type" hint={KEY_TYPE_DESCRIPTIONS[type]}>
                <Select
                  value={type}
                  onValueChange={(next) => setType(next as CreatableKeyType)}
                  disabled={pending}
                >
                  <SelectTrigger id="key-type" aria-label="Type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {types.map((option) => (
                      <SelectItem key={option} value={option}>
                        {KEY_TYPE_LABELS[option]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}

            <Field id="key-name" label="Name">
              <Input
                id="key-name"
                autoComplete="off"
                maxLength={80}
                placeholder={
                  type === "deploy"
                    ? "GitHub Actions"
                    : type === "signing"
                      ? "Production"
                      : "Production backend"
                }
                value={name}
                disabled={pending}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>

            {type === "api" ? (
              <>
                <Field id="key-expires" label="Expires">
                  <Select
                    value={String(expiry)}
                    onValueChange={(next) => setExpiry(Number(next) as ExpiryDays)}
                    disabled={pending}
                  >
                    <SelectTrigger id="key-expires" aria-label="Expires">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXPIRY_DAYS.map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {expiryLabel(days)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field
                  id="key-customers"
                  label="Customers"
                  hint={
                    customerMode === "any"
                      ? "Your server checks who's signed in and names their customer in x-hypequery-tenant-id on each request. Data that isn't per customer needs no header."
                      : "The key only ever sees these customers' rows. With several, each request names one."
                  }
                >
                  <Select
                    value={customerMode}
                    onValueChange={(next) => setCustomerMode(next as "any" | "specific")}
                    disabled={pending}
                  >
                    <SelectTrigger id="key-customers" aria-label="Customers">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="any">Any customer, named per request</SelectItem>
                      <SelectItem value="specific">Only specific customers</SelectItem>
                    </SelectContent>
                  </Select>
                  {customerMode === "specific" ? (
                    <MultiSelect
                      ariaLabel="Customer IDs"
                      options={knownCustomers}
                      value={customers}
                      onChange={setCustomers}
                      disabled={pending}
                      placeholder="Choose customers"
                      searchPlaceholder="Search customers"
                      canAdd={(text) => TENANT_ID.test(text)}
                    />
                  ) : null}
                </Field>
              </>
            ) : null}

            {type === "deploy" ? (
              <p className="text-base text-muted-foreground">
                Lets <code className="font-mono">hypequery deploy</code> publish to this project. It
                can&apos;t query data.
              </p>
            ) : null}

            {type === "api" || type === "signing" ? (
              <section aria-label="Access" className="space-y-2">
                <p className="text-base font-medium text-foreground">Access</p>
                {type === "signing" ? (
                  <p className="text-base text-muted-foreground">
                    Tokens this key signs act with these roles and scopes, narrowed by each
                    token&apos;s permission set and customer.
                  </p>
                ) : null}
                <KeyAccessFields
                  key={`${type}-${formKey}`}
                  idPrefix={`key-${type}`}
                  policy={policy}
                  value={claims}
                  onChange={setClaims}
                  disabled={pending}
                  {...(type === "api"
                    ? {
                        extraScopes: [
                          {
                            value: MCP_REQUIRED_SCOPE,
                            label: "Use with MCP",
                            description: "MCP clients can send this key to /mcp.",
                          },
                        ],
                      }
                    : {})}
                />
              </section>
            ) : null}

            {error ? <ErrorNotice message={error} /> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => close(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                loading={pending}
                loadingText="Creating…"
                disabled={!name.trim()}
              >
                Create key
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreatedKey({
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
        <DialogTitle>Copy your {KEY_TYPE_LABELS[created.type].toLowerCase()}</DialogTitle>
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
