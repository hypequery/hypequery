"use client";

import { RiFileCodeLine as FileCode2 } from "@remixicon/react";
import { useSearchParams } from "next/navigation";
import { ReadOnlyCodeEditor, type CodeLanguage } from "@/components/ui/read-only-code-editor";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import type { DatasetWorkspace } from "@/lib/datasets/overview";

function languageForPath(path: string): CodeLanguage {
  if (path.endsWith(".tsx")) return "typescript-react";
  if (path.endsWith(".jsx")) return "javascript-react";
  if (/\.(mjs|cjs|js)$/.test(path)) return "javascript";
  return "typescript";
}

type Viewing = NonNullable<DatasetWorkspace["viewing"]>;

export function DatasetSourceWorkspace({
  viewing,
  requestedFile,
}: {
  viewing: Viewing;
  requestedFile?: string;
}) {
  const searchParams = useSearchParams();
  const urlPath = searchParams.get("file");
  const initialPath = viewing.source?.files.some((file) => file.path === requestedFile)
    ? (requestedFile ?? "")
    : (viewing.source?.entrypoint ?? viewing.source?.files[0]?.path ?? "");
  const selectedPath = viewing.source?.files.some((file) => file.path === urlPath)
    ? (urlPath ?? "")
    : initialPath;
  const selected =
    viewing.source?.files.find((file) => file.path === selectedPath) ?? viewing.source?.files[0];

  function selectFile(path: string) {
    const next = new URLSearchParams(searchParams.toString());
    next.set("file", path);
    // Production may advance while this immutable snapshot is open.
    if (!viewing.draft) next.set("deployment", viewing.releaseIdentity);
    // Every file is already here: update the URL (useSearchParams follows it)
    // without asking the server to render the page again.
    window.history.replaceState(null, "", `/datasets?${next.toString()}`);
  }

  if (!viewing.source && viewing.releaseSource === "chat") {
    return (
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border">
        <div className="border-b border-border bg-bg-alt px-4 py-3 text-base text-text-dim">
          Saved dataset contract · Read only
        </div>
        <ReadOnlyCodeEditor
          value={JSON.stringify({ datasets: viewing.datasets }, null, 2)}
          ariaLabel="Dataset contract"
          language="javascript"
          className="min-h-0 flex-1"
        />
      </section>
    );
  }
  if (!viewing.source) {
    return (
      <section className="flex items-start gap-3 rounded-xl border border-border px-4 py-5 text-muted-foreground">
        <FileCode2 className="mt-0.5 size-4" />
        <div>
          <p className="text-base">Source files were not included with this deployment.</p>
          <p className="mt-1 text-base text-text-dim">
            Deploy again with source snapshots enabled to inspect the captured project files here.
          </p>
        </div>
      </section>
    );
  }
  if (!selected) return null;

  return (
    <section className="flex min-h-0 flex-1 flex-col border-t border-border">
      <div className="shrink-0 border-b border-border bg-bg-alt px-3 py-2 text-base text-text-dim">
        <p>
          Read-only source snapshot ·{" "}
          {viewing.draft
            ? `Draft: ${viewing.draft.name}`
            : viewing.isLive
              ? "Production"
              : "Saved deployment"}
          {" · "}
          <span title={viewing.releaseIdentity}>{viewing.releaseIdentity.slice(0, 8)}</span>
        </p>
        {viewing.source.revision ? (
          <p className="mt-1 break-all">
            Reported Git revision:{" "}
            {viewing.source.revision.branch ? `${viewing.source.revision.branch} @ ` : ""}
            {viewing.source.revision.commit}
            {viewing.source.revision.dirty ? " · includes uncommitted changes" : ""}
          </p>
        ) : null}
        <p className="mt-1">
          Files captured at build time. Update them in your repository and deploy again.
        </p>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-3 py-1.5 text-base text-text-dim">
        <span className="truncate">
          {selected.path}
          {selected.path === viewing.source.entrypoint ? " · entrypoint" : ""}
        </span>
        {viewing.source.files.length > 1 ? (
          <Select value={selected.path} onValueChange={selectFile}>
            <SelectTrigger
              aria-label="Deployment source file"
              className="h-7 max-w-48 border-0 bg-transparent px-2 text-base shadow-none"
            >
              <span className="truncate">{selected.path}</span>
            </SelectTrigger>
            <SelectContent>
              {viewing.source.files.map((file) => (
                <SelectItem key={file.path} value={file.path}>
                  <span className="text-base">{file.path}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      {selected.contents === null ? (
        <p className="px-4 py-8 text-base text-muted-foreground">
          This binary file cannot be previewed.
        </p>
      ) : (
        <ReadOnlyCodeEditor
          value={selected.contents}
          ariaLabel={`${selected.path} deployed source`}
          language={languageForPath(selected.path)}
          className="min-h-0 flex-1"
        />
      )}
    </section>
  );
}
