"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MultiSelect } from "@/components/ui/multi-select";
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
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import { customerAccessApi } from "@/lib/customer-access/client";
import { formatDay } from "@/lib/text/date";
import { CreatedKey, type Created } from "./created-key";
import { KeyAccessFields, NO_CLAIMS, type KeyClaims } from "./key-access-fields";
import { firstRequest, type KeyExample } from "./key-audience";
import { keysApi } from "./keys-api";
import {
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

const expiryLabel = (days: number) => `${days} days (${formatDay(Date.now() + days * 86_400_000)})`;

const readCustomerOptions = async () =>
  (await customerAccessApi.customers()).map((customer) => ({
    value: customer.tenantKey,
    label: customer.displayName,
  }));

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
  // The project's customers to pick from. Without access to Customers, or for one
  // not seen yet, IDs can still be typed in.
  const { data: knownCustomers = [] } = useLoaded(readCustomerOptions, {
    enabled: open && customerMode === "specific",
  });
  const [claims, setClaims] = useState<KeyClaims>(NO_CLAIMS);
  const creating = useAsyncAction({ fallback: "Could not create the key." });
  const pending = creating.running;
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
    creating.reset();
    setCreated(null);
    setFormKey((current) => current + 1);
  };
  const close = (next: boolean) => {
    if (pending) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const customersInvalid =
    customerMode === "specific" &&
    (customers.length === 0 ||
      customers.length > 32 ||
      !customers.every((customer) => TENANT_ID.test(customer)));

  async function createApiKey(label: string): Promise<Created> {
    const specific = customerMode === "specific";
    const credential = await keysApi.createApiKey({
      label,
      roles: claims.roles,
      scopes: claims.scopes,
      tenantAuthority: specific
        ? { kind: "bound", tenants: customers }
        : { kind: "trusted-server" },
      expiresInDays: expiry,
    });
    onCreated(apiKeyRow({ ...credential, lastUsedAt: null, revokedAt: null }));
    return {
      type: "api",
      secret: credential.token,
      request: example
        ? firstRequest(
            example,
            specific ? "customer" : "backend",
            specific ? customers.join(", ") : null,
          )
        : null,
      scopedNote:
        example?.scoped && !specific
          ? `${example.dataset} is customer-scoped: put the signed-in customer's ID in x-hypequery-tenant-id, after your server has checked who they are.`
          : null,
    };
  }

  async function createDeployKey(label: string): Promise<Created> {
    const credential = await keysApi.createDeployKey(label);
    onCreated(deployKeyRow({ ...credential, lastUsedAt: null, revokedAt: null }));
    return { type: "deploy", secret: credential.token };
  }

  async function createSigningKey(label: string): Promise<Created> {
    const { key, privateKey, ...shape } = await keysApi.createSigningKey({
      label,
      roles: [...claims.roles],
      scopes: [...claims.scopes],
    });
    onCreated(signingKeyRow(key));
    return { type: "signing", secret: privateKey, kid: key.kid, shape };
  }

  const submit = () =>
    creating.run(async () => {
      const label = name.trim();
      if (!label) throw new Error("Name the key.");
      if (type === "api" && customersInvalid) throw new Error("Choose up to 32 customers.");
      const create = { api: createApiKey, deploy: createDeployKey, signing: createSigningKey };
      setCreated(await create[type](label));
    });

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

            {creating.error ? <ErrorNotice message={creating.error} /> : null}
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
