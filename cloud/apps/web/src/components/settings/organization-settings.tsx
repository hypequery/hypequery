"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InlineNotice, PageSection } from "@/components/ui/page-section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  isValidDomain,
  normalizeDomain,
  type OrganizationAccessPolicy,
} from "@/lib/organizations/access-policy";
import { useRouter } from "next/navigation";

type OrganizationIdentity = { name: string; slug: string };

async function responseError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as {
    error?: string | { message?: string };
  } | null;
  return typeof body?.error === "string" ? body.error : (body?.error?.message ?? fallback);
}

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
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [confirmSlug, setConfirmSlug] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identityNotice, setIdentityNotice] = useState<string | null>(null);

  const [policy, setPolicy] = useState(initialPolicy);
  const [domains, setDomains] = useState(initialPolicy.approvedDomains.join("\n"));
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);

  async function saveIdentity(confirm: boolean) {
    setSavingIdentity(true);
    setIdentityError(null);
    setIdentityNotice(null);
    try {
      const response = await fetch("/v1/org", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), slug: slug.trim(), confirm }),
      });
      if (!response.ok)
        throw new Error(await responseError(response, "Could not save the organisation."));
      const body = (await response.json()) as { organization: OrganizationIdentity };
      setIdentity(body.organization);
      setName(body.organization.name);
      setSlug(body.organization.slug);
      setConfirmSlug(false);
      setIdentityNotice("Organisation saved.");
      router.refresh();
    } catch (error) {
      setIdentityError(error instanceof Error ? error.message : "Could not save the organisation.");
    } finally {
      setSavingIdentity(false);
    }
  }

  function submitIdentity() {
    setIdentityNotice(null);
    if (name.trim().length < 2) {
      setIdentityError("Use at least 2 characters for the name.");
      return;
    }
    if (slug.trim() !== identity.slug) setConfirmSlug(true);
    else void saveIdentity(false);
  }

  async function savePolicy() {
    setPolicyError(null);
    setPolicyNotice(null);
    const approvedDomains = domains
      .split(/[\s,]+/)
      .map(normalizeDomain)
      .filter(Boolean);
    // The server drops anything that isn't a domain; say so instead of saving without it.
    const invalid = approvedDomains.filter((domain) => !isValidDomain(domain));
    if (policy.inviteMode === "approved-domains" && invalid.length) {
      setPolicyError(
        `Not ${invalid.length === 1 ? "a domain" : "domains"}: ${invalid.join(", ")}.`,
      );
      return;
    }
    setSavingPolicy(true);
    try {
      const response = await fetch("/v1/org/access-policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteMode: policy.inviteMode, approvedDomains }),
      });
      if (!response.ok)
        throw new Error(await responseError(response, "Could not save invitation access."));
      const body = (await response.json()) as { policy: OrganizationAccessPolicy };
      setPolicy(body.policy);
      setDomains(body.policy.approvedDomains.join("\n"));
      setPolicyNotice("Invitation access saved.");
      router.refresh();
    } catch (error) {
      setPolicyError(error instanceof Error ? error.message : "Could not save invitation access.");
    } finally {
      setSavingPolicy(false);
    }
  }

  return (
    <>
      <PageSection id="organisation-settings-heading" title="Organisation">
        <form
          className="max-w-2xl space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            submitIdentity();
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
          {identityError ? (
            <ErrorNotice message={identityError} />
          ) : identityNotice ? (
            <InlineNotice>{identityNotice}</InlineNotice>
          ) : null}
          <Button
            type="submit"
            size="sm"
            loading={savingIdentity}
            loadingText="Saving…"
            disabled={!name.trim() || !slug.trim()}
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
          {policy.inviteMode === "approved-domains" ? (
            <Field id="approved-domains" label="Approved domains">
              <Textarea
                id="approved-domains"
                placeholder="acme.com"
                value={domains}
                rows={4}
                onChange={(event) => setDomains(event.target.value)}
              />
            </Field>
          ) : null}
          {policyError ? (
            <ErrorNotice message={policyError} />
          ) : policyNotice ? (
            <InlineNotice>{policyNotice}</InlineNotice>
          ) : null}
          <Button
            type="button"
            size="sm"
            loading={savingPolicy}
            loadingText="Saving…"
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
        pending={savingIdentity}
        error={identityError}
        onConfirm={() => void saveIdentity(true)}
        onCancel={() => {
          setConfirmSlug(false);
          setIdentityError(null);
        }}
      />
    </>
  );
}
