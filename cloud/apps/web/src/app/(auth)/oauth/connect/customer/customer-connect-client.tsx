"use client";

import { useState } from "react";

import { PageHeading } from "@/components/app/page-heading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/components/ui/error-notice";

type Company = { id: string; displayName: string; host: string };
type Discovery = {
  companies: Company[];
  hint: "public-email" | "invalid-email" | "too-short" | null;
};

/** Shown whenever no listed company matches: the same for unlisted and nonexistent ones. */
const ASK_PROVIDER =
  "We couldn't find that company in the hypequery app. Ask your provider for their hypequery connection URL, and add that to your AI assistant instead.";

async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? "Something went wrong. Try again.");
  return result;
}

/**
 * Find the company by work email, or by the start of its name, then
 * continue to its own sign-in. Only companies that chose to be listed are
 * ever found.
 */
export function CustomerConnectClient({ oauthQuery }: { oauthQuery: string }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [byName, setByName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function discover(query: { email: string } | { name: string }) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await post<Discovery>("/api/oauth/customer/discover", query);
      setCompanies(result.companies);
      if (result.hint === "public-email") {
        setNotice(
          "That's a personal email address. Use your work email, or search by company name.",
        );
        setByName(true);
      } else if (result.hint === "invalid-email") {
        setNotice("Enter your work email address.");
      } else if (result.hint === "too-short") {
        setNotice("Type at least three letters of the company's name.");
      } else if (result.companies.length === 0) {
        if ("email" in query) {
          setNotice("No company matched that email. Search by company name instead.");
          setByName(true);
        } else {
          setNotice(ASK_PROVIDER);
        }
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function signIn(company: Company) {
    setBusy(true);
    setError(null);
    try {
      const { redirectTo } = await post<{ redirectTo: string }>("/api/oauth/customer/start", {
        oauthQuery,
        company: company.id,
      });
      window.location.assign(redirectTo);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[440px] bg-bg/90 p-7">
      <PageHeading
        title="Find your company"
        description="Connect to the company whose data you want to ask about. You'll sign in with their login, and see only your own organisation's data."
      />
      <form
        className="mt-6 space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void discover({ email });
        }}
      >
        <label className="block text-base text-foreground" htmlFor="customer-email">
          Work email
        </label>
        <div className="flex gap-2">
          <Input
            id="customer-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@yourcompany.com"
            disabled={busy}
          />
          <Button type="submit" loading={busy} disabled={!email}>
            Find
          </Button>
        </div>
      </form>
      {byName ? (
        <form
          className="mt-4 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void discover({ name });
          }}
        >
          <label className="block text-base text-foreground" htmlFor="customer-company">
            Company name
          </label>
          <div className="flex gap-2">
            <Input
              id="customer-company"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="The company that provides your data"
              disabled={busy}
            />
            <Button
              type="submit"
              variant="outline"
              loading={busy}
              disabled={name.trim().length < 3}
            >
              Search
            </Button>
          </div>
        </form>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-3 px-0 text-base text-muted-foreground underline underline-offset-4"
          onClick={() => setByName(true)}
        >
          Search by company name instead
        </Button>
      )}
      {notice ? (
        <p className="mt-4 text-base leading-relaxed text-muted-foreground">{notice}</p>
      ) : null}
      {companies && companies.length > 0 ? (
        <p className="mt-5 text-base leading-relaxed text-muted-foreground">
          Company names are chosen by each company and aren&apos;t verified by hypequery. Check the
          address under the name is the one your provider gave you before you sign in.
        </p>
      ) : null}
      {companies && companies.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {companies.map((company) => (
            <li key={company.id}>
              <Button
                type="button"
                variant="outline"
                className="h-auto w-full justify-between py-3"
                disabled={busy}
                onClick={() => void signIn(company)}
              >
                <span className="min-w-0 text-left">
                  <span className="block truncate">{company.displayName}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {company.host}
                  </span>
                </span>
                <span className="shrink-0 text-base text-muted-foreground">
                  Sign in with their login
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <ErrorNotice message={error} className="mt-5" /> : null}
    </div>
  );
}
