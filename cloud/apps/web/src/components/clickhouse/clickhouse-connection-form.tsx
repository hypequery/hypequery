import { RiCheckboxCircleLine as CheckCircle2, RiLockLine as Lock } from "@remixicon/react";
import type { UseFormReturn } from "react-hook-form";
import { InfoTip } from "@/components/ui/info-tip";
import { Button } from "@/components/ui/button";
import { OnboardingBackButton } from "@/components/onboarding/onboarding-actions";
import { ONBOARDING_PRIMARY } from "@/components/onboarding/onboarding-styles";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import type { ReadonlyAccessReport } from "@hypequery/onboard-engine/access-profile";
import type { ConnectionFix } from "@/lib/clickhouse/connection-fixes";
import { ClickHouseDatabasePicker } from "./clickhouse-database-picker";
import { ConnectionCapabilityNotice, ConnectionFixNotice } from "./connection-capability-notice";
import type { DatabaseSelection, ListedDatabase } from "./database-selection";
import { ReadonlyRiskNotice } from "./readonly-risk-notice";
import { ErrorNotice } from "@/components/ui/error-notice";

export type ClickHouseFormValues = {
  host: string;
  /** The default database; empty until the user chooses one after a test. */
  database: string;
  /** Every chosen database, the default first. */
  databases: string[];
  username: string;
  password: string;
  checkQueryLog?: boolean;
};
export type ConnectionResult =
  | { status: "idle" }
  | { status: "testing"; signature: string }
  | {
      status: "success";
      /** The host and credentials tested. */
      signature: string;
      /** The databases whose grants were checked (`selectionKey`). */
      testedSelection: string;
      access?: ReadonlyAccessReport;
      databases: ListedDatabase[];
      currentDatabase: string | null;
      databasesError?: string;
      databasesTruncated?: boolean;
      /** The default that was chosen, when the server has no such database. */
      missingDatabase?: string;
      /** Saving this tested connection failed; the test, and the databases it listed, stand. */
      saveError?: string;
    }
  | { status: "error"; signature: string; message: string; fixes?: readonly ConnectionFix[] };

/** The tested user leaves protections out: warn, without blocking the save. */
export function readonlyRisksFor(connection: ConnectionResult) {
  return connection.status === "success" && connection.access?.risks.length
    ? connection.access
    : null;
}

/**
 * Host and credentials first; a successful test lists the databases the user
 * can see, and the user chooses which ones to use and the default. Nothing is
 * pre-filled out of sight.
 */
export function ClickHouseConnectionForm({
  form,
  connection,
  connectionIsCurrent,
  connected,
  selection,
  onSelectionChange,
  grantsCurrent,
  advancing,
  onSubmit,
  onTest,
  onBack,
  submitLabel,
  className = "mt-9",
  framed = true,
}: {
  form: UseFormReturn<ClickHouseFormValues>;
  connection: ConnectionResult;
  connectionIsCurrent: boolean;
  connected: boolean;
  selection: DatabaseSelection;
  onSelectionChange: (selection: DatabaseSelection) => void;
  /** The capabilities shown were checked for the databases chosen now. */
  grantsCurrent: boolean;
  advancing: boolean;
  savedConnection: boolean;
  onSubmit: (values: ClickHouseFormValues) => Promise<void>;
  onTest: (values: ClickHouseFormValues) => Promise<void>;
  /** Left out where there is nothing to go back to (Settings with no saved connection). */
  onBack?: () => void;
  /** Defaults to onboarding's "Continue". */
  submitLabel?: React.ReactNode;
  className?: string;
  /** The fields in a bordered panel, as onboarding shows them; Settings leaves them on the page. */
  framed?: boolean;
}) {
  const testing = connection.status === "testing";
  const busy = advancing || testing;
  const readonlyRisks = connectionIsCurrent ? readonlyRisksFor(connection) : null;
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className={`${className} space-y-5`}>
        <div
          className={framed ? "space-y-4 rounded-xl border border-border bg-card p-5" : "space-y-4"}
        >
          <ConnectionField
            rhfForm={form}
            name="host"
            label="Host"
            placeholder="https://example.clickhouse.cloud:8443"
            type="url"
            autoFocus
            disabled={busy}
            rules={{ required: "Enter your ClickHouse host.", validate: validUrl }}
          />
          <ConnectionField
            rhfForm={form}
            name="username"
            label="Username"
            autoComplete="username"
            disabled={busy}
            rules={{ required: "Enter a username." }}
          />
          <ConnectionField
            rhfForm={form}
            name="password"
            label="Password"
            placeholder="••••••••••••"
            type="password"
            autoComplete="current-password"
            disabled={busy}
            rules={{ required: "Enter a password." }}
          />
          {connectionIsCurrent && connection.status === "success" ? (
            <>
              <ConnectionSuccess>Connected: a test query ran.</ConnectionSuccess>
              {connection.missingDatabase ? (
                <ErrorNotice
                  message={`This server has no database named ${connection.missingDatabase}. Check the databases chosen below.`}
                />
              ) : null}
              <ClickHouseDatabasePicker
                databases={connection.databases}
                selection={selection}
                onChange={onSelectionChange}
                error={connection.databasesError}
                truncated={connection.databasesTruncated}
                disabled={busy}
              />
              {selection.databases.length && !grantsCurrent ? (
                <p className="text-base text-muted-foreground">
                  Test again to check SELECT access on the databases you chose.
                </p>
              ) : null}
            </>
          ) : null}
          {connectionIsCurrent &&
          connection.status === "success" &&
          connection.access?.capabilities ? (
            <ConnectionCapabilityNotice
              capabilities={
                grantsCurrent
                  ? connection.access.capabilities
                  : connection.access.capabilities.filter((item) => item.id !== "database")
              }
            />
          ) : null}
          {readonlyRisks ? <ReadonlyRiskNotice access={readonlyRisks} /> : null}
          {connectionIsCurrent && connection.status === "error" ? (
            <ErrorNotice message={connection.message} />
          ) : null}
          {connectionIsCurrent && connection.status === "success" && connection.saveError ? (
            <ErrorNotice message={connection.saveError} />
          ) : null}
          {connectionIsCurrent && connection.status === "error" && connection.fixes ? (
            <ConnectionFixNotice fixes={connection.fixes} />
          ) : null}
          <p className="flex gap-2.5 text-base leading-relaxed text-muted-foreground">
            <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>
              Encrypted at rest and never shown to the assistant. We recommend a read-only user.{" "}
              <InfoTip about="the ClickHouse user" className="align-text-bottom">
                Give it SELECT on the tables hypequery should query. Write-capable credentials are
                accepted; hypequery forces its data queries to run read-only.
              </InfoTip>
            </span>
          </p>
        </div>
        <div className="flex flex-col items-stretch gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
          {onBack ? <OnboardingBackButton onClick={onBack} disabled={busy} /> : <span />}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <Button
              size="default"
              type="button"
              variant="outline"
              loading={testing}
              loadingText="Testing…"
              disabled={advancing || !form.formState.isValid}
              onClick={form.handleSubmit(onTest)}
              className="px-3 sm:px-5"
            >
              {connectionIsCurrent && connection.status !== "testing"
                ? "Test again"
                : "Test connection"}
            </Button>
            <Button
              size="default"
              type="submit"
              loading={advancing}
              loadingText="Saving…"
              disabled={!connected || testing}
              className={ONBOARDING_PRIMARY}
            >
              {submitLabel ?? "Continue"}
            </Button>
          </div>
        </div>
      </form>
    </Form>
  );
}

function ConnectionField({
  rhfForm,
  name,
  label,
  rules,
  ...inputProps
}: {
  rhfForm: UseFormReturn<ClickHouseFormValues>;
  name: "host" | "username" | "password";
  label: string;
  rules: object;
} & Omit<React.ComponentProps<typeof Input>, "name" | "form">) {
  return (
    <FormField
      control={rhfForm.control}
      name={name}
      rules={rules}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input {...inputProps} {...field} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

function ConnectionSuccess({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-lg bg-success-soft px-3.5 py-3 text-base text-success"
    >
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
      <p>{children}</p>
    </div>
  );
}

function validUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? true
      : "Enter an HTTP or HTTPS URL.";
  } catch {
    return "Enter a valid ClickHouse URL.";
  }
}
