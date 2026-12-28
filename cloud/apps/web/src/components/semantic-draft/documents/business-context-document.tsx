"use client";
import type { ReactNode } from "react";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { EditableList } from "./editable-list";
import { EditablePairs } from "./editable-pairs";
import { EditableText } from "./editable-text";
import { SaveState } from "./save-state";
import { useProfileAutosave } from "./use-profile-autosave";

/** Text sections: key, heading, what belongs there, and whether it fits on one line. */
const TEXT = [
  ["summary", "Summary", "What the business does, and for whom", false],
  ["industry", "Industry", "e.g. B2B SaaS, marketplace, e-commerce", true],
  [
    "businessModel",
    "Business model",
    "How you make money: subscriptions, usage, one-off sales…",
    false,
  ],
  ["customers", "Customers", "Who buys, and how you group them (plans, segments, regions)", false],
  ["audience", "Who uses this data", "Teams and roles that ask questions of it", false],
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-1">
      <h3 className="text-base font-medium uppercase tracking-wide text-text-dim">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Business context as a page you write in, like a notes app: click any text
 * and type; it saves when you leave the field. KPIs, conventions and
 * caveats are written here too (decision 0014): they're what the
 * assistant reads, and never change a formula on their own.
 */
export function BusinessContextDocument({
  profile,
  onSaveProfile,
}: {
  profile: BusinessProfile;
  /** Unset when the document is read-only (a published version). */
  onSaveProfile?: (profile: BusinessProfile) => Promise<string | null>;
}) {
  const readOnly = !onSaveProfile;
  const autosave = useProfileAutosave(profile, onSaveProfile);
  const none = readOnly ? "Not recorded yet." : undefined;
  return (
    <article className="w-full max-w-2xl space-y-6 pb-6">
      <header className="space-y-1">
        <div className="flex items-baseline gap-3">
          <h2 className="text-xl font-semibold">Business context</h2>
          <span className="ml-auto">
            <SaveState status={autosave.status} onRetry={autosave.retry} />
          </span>
        </div>
        <p className="text-base text-text-dim">
          What the assistant knows about your business. It reads this before every answer
          {readOnly ? "." : "; click any text to change it."}
        </p>
      </header>
      {TEXT.map(([key, title, placeholder, singleLine]) => (
        <Section key={key} title={title}>
          <EditableText
            label={title}
            readOnly={readOnly}
            singleLine={singleLine}
            value={profile[key] ?? ""}
            placeholder={none ?? placeholder}
            onCommit={(value) => autosave.save({ [key]: value })}
          />
        </Section>
      ))}
      <Section title="Goals">
        <EditableList
          label="Goals"
          readOnly={readOnly}
          items={profile.goals ?? []}
          placeholder={none ?? "A decision the data should help with"}
          onCommit={(goals) => autosave.save({ goals })}
        />
      </Section>
      <Section title="KPIs">
        <EditablePairs
          saving={autosave.status.kind === "saving"}
          noun="KPI"
          readOnly={readOnly}
          rows={(profile.kpis ?? []).map((kpi) => ({ name: kpi.name, detail: kpi.definition }))}
          namePlaceholder="KPI name, e.g. MRR"
          detailPlaceholder="How you define it"
          emptyText="No KPIs recorded yet."
          onCommit={(rows) =>
            autosave.save({ kpis: rows.map((row) => ({ name: row.name, definition: row.detail })) })
          }
        />
      </Section>
      <Section title="Conventions">
        <EditableText
          label="Conventions"
          readOnly={readOnly}
          value={profile.conventions ?? ""}
          placeholder={none ?? "Currency, time zone, fiscal year…"}
          onCommit={(conventions) => autosave.save({ conventions })}
        />
      </Section>
      <Section title="Caveats">
        <EditableList
          label="Caveats"
          readOnly={readOnly}
          items={profile.caveats ?? []}
          placeholder={none ?? "A data quirk worth knowing"}
          onCommit={(caveats) => autosave.save({ caveats })}
        />
      </Section>
    </article>
  );
}
