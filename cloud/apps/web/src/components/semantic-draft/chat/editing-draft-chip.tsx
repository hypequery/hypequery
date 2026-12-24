/**
 * The chat input's "Editing <draft>" chip. Before the first publish the one
 * working copy's generated name (keen-otter-70) is storage only, as in the
 * header switcher, so the chip says Draft.
 */
export function EditingDraftChip({ name, firstPublish }: { name: string; firstPublish: boolean }) {
  return (
    <span className="mr-1 inline-flex h-6 min-w-0 items-center gap-1 rounded-md border border-border bg-bg-alt px-2 text-xs">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-draft" />
      {firstPublish ? (
        <span>Draft</span>
      ) : (
        <>
          <span className="hidden sm:inline">Editing</span>
          <span className="truncate font-mono">{name}</span>
        </>
      )}
    </span>
  );
}
