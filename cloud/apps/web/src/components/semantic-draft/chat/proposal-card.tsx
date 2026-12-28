import { RiAddLine as Plus, RiLockLine as Lock } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type ChatDraft = { id: string; name: string };

/** The offer under a reply that proposed a change: start a draft, or use one of yours. */
export function ProposalCard({
  drafts,
  starting,
  onStart,
  onExisting,
}: {
  drafts: readonly ChatDraft[];
  starting: boolean;
  onStart: () => void;
  onExisting: (draftId: string) => void;
}) {
  return (
    <section
      aria-label="Start a draft for this change"
      className="flex flex-col gap-2.5 rounded-xl border border-accent-hi bg-card px-3.5 py-3.5"
    >
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <Lock aria-hidden className="size-3.5 text-accent" />
        Start a draft for this change?
      </h3>
      <p className="text-base leading-relaxed text-muted-foreground">
        I&apos;ll copy Production into a new draft, make the change there and switch you to it. Your
        API keeps serving Production until you publish.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" loading={starting} onClick={onStart}>
          <Plus />
          Start draft and make the change
        </Button>
        {drafts.length ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" size="sm" disabled={starting}>
                Add to an existing draft…
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 rounded-lg p-1.5">
              <p className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Drafts
              </p>
              {drafts.map((draft) => (
                <Button
                  key={draft.id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start gap-2 font-mono"
                  onClick={() => onExisting(draft.id)}
                >
                  <span aria-hidden className="size-2 rounded-full bg-draft" />
                  {draft.name}
                </Button>
              ))}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
    </section>
  );
}
