"use client";
import { useState } from "react";
import Link from "next/link";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { Button } from "@/components/ui/button";
import { CustomerAccess } from "./customer-access";

/**
 * Customer access as an onboarding step: Finish waits until it's done, and
 * skipping leaves the "Customer access not set up" badge beside Connect.
 */
export function CustomerAccessStep({
  canView,
  canManage,
}: {
  canView: boolean;
  canManage: boolean;
}) {
  const [done, setDone] = useState(false);
  return (
    <div className="w-full max-w-[640px]">
      <OnboardingPageHeading
        title="Customers"
        description="Make sure each of your customers' users only ever sees that customer's rows."
      />
      <div className="mt-6">
        {canView ? (
          <CustomerAccess canManage={canManage} onDoneChange={setDone} />
        ) : (
          <p className="text-base text-muted-foreground">
            Ask an organisation owner or admin to set up customer access. You can finish now.
          </p>
        )}
      </div>
      <div className="mt-8 flex items-center justify-between">
        <Button
          size="default"
          asChild
          variant="ghost"
          className="px-0 text-base text-text-dim hover:bg-transparent hover:text-foreground"
        >
          <Link href="/onboarding/datasets">← Back</Link>
        </Button>
        {done || !canView ? (
          <Button size="default" asChild>
            <Link href="/datasets">
              Finish<span aria-hidden>→</span>
            </Link>
          </Button>
        ) : (
          <div className="flex items-center gap-4">
            <Link
              href="/datasets"
              className="font-mono text-base uppercase tracking-[0.08em] text-text-dim underline decoration-border-strong underline-offset-4 transition hover:text-foreground"
            >
              Skip for now
            </Link>
            <Button size="default" type="button" disabled>
              Finish<span aria-hidden>→</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
