"use client";
import { RiFileTextLine as Document } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import {
  DOCUMENT_LABELS,
  type DraftDocument,
} from "@/lib/semantic-draft/documents/document-writes";
import { openDocument } from "@/lib/semantic-draft/client/chat-events";

/**
 * Says which model documents the turn wrote to, each with a button that shows
 * it beside the chat, so nothing is written to them unannounced.
 */
export function DocumentWritesNote({ documents }: { documents: readonly DraftDocument[] }) {
  if (!documents.length) return null;
  const names = documents.map((document) => DOCUMENT_LABELS[document]);
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 text-base text-muted-foreground"
    >
      <Document aria-hidden className="size-3.5" />
      <span>Saved to your {names.join(" and ")}</span>
      {documents.map((document) => (
        <Button
          key={document}
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 px-2 text-base"
          onClick={() => openDocument(document)}
        >
          View {DOCUMENT_LABELS[document].toLowerCase()}
        </Button>
      ))}
    </div>
  );
}
