"use client";

import { useState } from "react";
import { ClickHouseConnectionForm } from "@/components/clickhouse/clickhouse-connection-form";
import { ClickHouseConnectionSummary } from "@/components/clickhouse/clickhouse-connection-summary";
import { OnboardingFormSkeleton } from "@/components/onboarding/onboarding-form-skeleton";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { useClickHouseConnection } from "@/components/clickhouse/use-clickhouse-connection";
import { Card, CardContent } from "@/components/ui/card";

export function ConnectClient({
  token,
  project,
  organization,
}: {
  token: string;
  project: string;
  organization: string;
}) {
  const [done, setDone] = useState(false);
  const clickhouse = useClickHouseConnection({
    onSaved: () => setDone(true),
    connectionEndpoint: `/api/connect/${encodeURIComponent(token)}`,
    accessEndpoint: null,
    linkToken: token,
  });
  return (
    <Card className="mx-auto w-full max-w-[560px]">
      <CardContent className="p-6">
        {done ? (
          <OnboardingPageHeading
            title="ClickHouse is connected"
            description={`Saved for ${project}. Go back to Claude and tell it you're done; it will check the connection.`}
          />
        ) : (
          <>
            <OnboardingPageHeading
              title="Connect ClickHouse"
              description={`For ${project} in ${organization}. Enter the details here, not in chat: a read-only ClickHouse user is best.`}
            />
            {clickhouse.loadingExisting ? (
              <OnboardingFormSkeleton fields={4} />
            ) : clickhouse.savedConnection && !clickhouse.replacing ? (
              <ClickHouseConnectionSummary
                connection={clickhouse.savedConnection}
                access={clickhouse.savedAccess}
                advancing={false}
                onReplace={() => clickhouse.setReplacing(true)}
                onContinue={() => setDone(true)}
                className="mt-6 rounded-xl border border-border bg-card px-5"
              />
            ) : (
              <ClickHouseConnectionForm
                form={clickhouse.form}
                connection={clickhouse.connection}
                connectionIsCurrent={clickhouse.connectionIsCurrent}
                connected={clickhouse.connected}
                selection={clickhouse.selection}
                onSelectionChange={clickhouse.setSelection}
                grantsCurrent={clickhouse.grantsCurrent}
                advancing={clickhouse.saving}
                savedConnection={Boolean(clickhouse.savedConnection)}
                onSubmit={clickhouse.saveConnection}
                submitLabel="Save connection"
                onTest={clickhouse.testConnection}
                className="mt-6"
                // Back to the saved connection; without one there is nowhere to go.
                onBack={
                  clickhouse.savedConnection ? () => clickhouse.setReplacing(false) : undefined
                }
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
