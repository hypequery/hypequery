"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageSection } from "@/components/ui/page-section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import {
  isValidDomain,
  normalizeDomain,
  type OrganizationAccessPolicy,
} from "@/lib/organizations/access-policy";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

type OrganizationIdentity = { name: string; slug: string };

export function OrganizationSettings({
  initialIdentity,
  initialPolicy,
}: {
  initialIdentity: OrganizationIdentity;
  initialPolicy: OrganizationAccessPolicy;
}) {
  const router = useRouter();
  const [identity, setIdentity] = useState(initialIdentity);
  const [name, setName] = useState(initialIdentity.name);
  const [slug, setSlug] = useState(initialIdentity.slug);
  const [confirmSlug, setConfirmSlug] = useState(false);
  const savingIdentity = useAsyncAction({ fallback: "Could not save the organisation." });

  const [savedPolicy, setSavedPolicy] = useState(initialPolicy);
  const [policy, setPolicy] = useState(initialPolicy);
  const [domains, setDomains] = useState(initialPolicy.approvedDomains.join("\n"));
  const savingPolicy = useAsyncAction({ fallback: "Could not save invitation access." });

  const identityChanged = name.trim() !== identity.name || slug.trim() !== identity.slug;
  const policyChanged =
    policy.inviteMode !== savedPolicy.inviteMode ||
    domains !== savedPolicy.approvedDomains.join("\n");

  function saveIdentity() {
    return savingIdentity.run(async () => {
      if (name.trim().length < 2) throw new Error("Use at least 2 characters for the name.");
      const changesSlug = slug.trim() !== identity.slug;
      if (changesSlug && !confirmSlug) return setConfirmSlug(true);
      const { organization } = await requestJson<{ organization: OrganizationIdentity }>(
        "/v1/org",
        withJson("PATCH", { name: name.trim(), slug: slug.trim(), confirm: changesSlug }),
      );
      setIdentity(organization);
      setName(organization.name);
      setSlug(organization.slug);
      setConfirmSlug(false);
      toast.success("Organisation saved");
      router.refresh();
    });
  }

  function savePolicy() {
    return savingPolicy.run(async () => {
      const approvedDomains = domains
        .split(/[\s,]+/)
        .map(normalizeDomain)
        .filter(Boolean);
      // The server drops anything that isn't a domain; say so instead of saving without it.
      const invalid = approvedDomains.filter((domain) => !isValidDomain(domain));
      if (policy.inviteMode === "approved-domains" && invalid.length)
        throw new Error(
          `Not ${invalid.length === 1 ? "a domain" : "domains"}: ${invalid.join(", ")}.`,
        );
      const { policy: saved } = await requestJson<{ policy: OrganizationAccessPolicy }>(
        "/v1/org/access-policy",
        withJson("PUT", { inviteMode: policy.inviteMode, approvedDomains }),
      );
      setPolicy(saved);
      setSavedPolicy(saved);
      setDomains(saved.approvedDomains.join("\n"));
      toast.success("Invitation access saved");
      router.refresh();
    });
  }

  return (
    <>
      <PageSection id="organisation-settings-heading" title="Organisation">
        <form
          className="max-w-2xl space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveIdentity();
          }}
        >
          <Field id="organisation-name" label="Name">
            <Input
              id="organisation-name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field id="organisation-slug" label="Slug">
            <Input
              id="organisation-slug"
              value={slug}
              maxLength={64}
              onChange={(event) => setSlug(event.target.value)}
            />
          </Field>
          {savingIdentity.error ? <ErrorNotice message={savingIdentity.error} /> : null}
          <Button
            type="submit"
            size="sm"
            loading={savingIdentity.running}
            loadingText="Saving…"
            disabled={!name.trim() || !slug.trim() || !identityChanged}
          >
            Save organisation
          </Button>
        </form>
      </PageSection>

      <PageSection id="invitation-access-heading" title="Invitation access">
        <div className="max-w-2xl space-y-4">
          <Field id="invite-mode" label="Who can be invited">
            <Select
              value={policy.inviteMode}
              onValueChange={(inviteMode: OrganizationAccessPolicy["inviteMode"]) =>
                setPolicy((current) => ({ ...current, inviteMode }))
              }
            >
              <SelectTrigger id="invite-mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any-email">Any email address</SelectItem>
                <SelectItem value="approved-domains">Only approved domains</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field
            id="approved-domains"
            label="Approved domains"
            hint="Used with “Only approved domains”."
          >
            <Textarea
              id="approved-domains"
              placeholder="acme.com"
              value={domains}
              rows={4}
              disabled={policy.inviteMode !== "approved-domains"}
              onChange={(event) => setDomains(event.target.value)}
            />
          </Field>
          {savingPolicy.error ? <ErrorNotice message={savingPolicy.error} /> : null}
          <Button
            type="button"
            size="sm"
            loading={savingPolicy.running}
            loadingText="Saving…"
            disabled={!policyChanged}
            onClick={() => void savePolicy()}
          >
            Save invitation access
          </Button>
        </div>
      </PageSection>

      <ConfirmDialog
        open={confirmSlug}
        title="Change the organisation slug?"
        description={`The slug changes from “${identity.slug}” to “${slug.trim()}”. CLI and organisation links will use the new slug; existing projects keep their API addresses.`}
        confirmLabel="Change slug"
        pendingLabel="Saving…"
        pending={savingIdentity.running}
        error={savingIdentity.error}
        onConfirm={() => void saveIdentity()}
        onCancel={() => {
          setConfirmSlug(false);
          savingIdentity.reset();
        }}
      />
    </>
  );
}
