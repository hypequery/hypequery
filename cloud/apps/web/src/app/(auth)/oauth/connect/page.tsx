import Link from "next/link";
import { RiBuilding2Line as Building, RiTeamLine as Team } from "@remixicon/react";

import { PageHeading } from "@/components/app/page-heading";
import { AuthNotice } from "@/components/auth/auth-notice";
import { isConnectorConsent } from "@/lib/connector/consent";
import { oauthQueryFrom, type SearchParams } from "./oauth-query";

export const dynamic = "force-dynamic";

/**
 * Someone connecting the hypequery app who isn't signed in to the app.
 * A team member signs in as before; a customer of a company on hypequery
 * finds that company and signs in with the company's own login instead.
 */
export default async function ConnectChoicePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const oauthQuery = oauthQueryFrom(await searchParams);
  if (!isConnectorConsent(oauthQuery)) {
    return (
      <AuthNotice
        title="Invalid connection request"
        description="Return to your AI assistant and connect to hypequery again."
      />
    );
  }
  const options = [
    {
      href: `/login?${oauthQuery}`,
      icon: Team,
      title: "I'm on a hypequery team",
      body: "Sign in to hypequery to work with your organisation's projects.",
    },
    {
      href: `/oauth/connect/customer?${oauthQuery}`,
      icon: Building,
      title: "I'm a customer of a company that uses hypequery",
      body: "Sign in with that company's login to ask about your own data.",
    },
  ];
  return (
    <div className="mx-auto w-full max-w-[440px] bg-bg/90 p-7">
      <PageHeading title="Connect to hypequery" description="How do you use hypequery?" />
      <ul className="mt-6 space-y-2">
        {options.map((option) => (
          <li key={option.href}>
            <Link
              href={option.href}
              className="flex items-start gap-3 border border-border p-4 transition hover:border-border-strong hover:bg-accent-soft"
            >
              <option.icon className="mt-0.5 size-4 shrink-0 text-accent" />
              <span>
                <span className="block text-base font-medium text-foreground">{option.title}</span>
                <span className="mt-1 block text-base leading-relaxed text-muted-foreground">
                  {option.body}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
