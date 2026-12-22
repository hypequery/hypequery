import { RiArrowLeftLine as ArrowLeft } from "@remixicon/react";
import { IconButton, Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { slugifyDeploymentTarget } from "./deployment-target-utils";
import { ErrorNotice } from "@/components/ui/error-notice";

export function DeploymentTargetCreateForm({
  value,
  creating,
  error,
  onChange,
  onBack,
  onSubmit,
}: {
  value: string;
  creating: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onBack: () => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="p-3">
      <div className="flex h-7 items-center gap-1.5">
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Back to projects"
          aria-label="Back to projects"
          onClick={onBack}
          className="-ml-1 size-6 text-text-dim"
        >
          <ArrowLeft />
        </IconButton>
        <p className="text-base font-medium text-foreground">New project</p>
      </div>
      <Field
        id="target-name"
        label="Project name"
        hint="Gets its own database connection, data model, keys and dashboards."
        className="mt-3"
      >
        <Input
          id="target-name"
          autoFocus
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="e.g. Analytics"
          maxLength={80}
          required
        />
      </Field>
      {error ? <ErrorNotice message={error} className="mt-3" /> : null}
      <div className="mt-4 flex justify-end">
        <Button
          type="submit"
          size="sm"
          loading={creating}
          loadingText="Creating…"
          disabled={!slugifyDeploymentTarget(value)}
        >
          Create project
        </Button>
      </div>
    </form>
  );
}
