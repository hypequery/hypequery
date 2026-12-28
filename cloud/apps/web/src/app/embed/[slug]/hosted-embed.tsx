"use client";
import { EmbedFrame } from "@hypequery/embed/internal/frame";

/** The embed fills the iframe; the host sizes the iframe. */
export function HostedEmbed(props: {
  readonly allowedOrigins: readonly string[];
  readonly apiOrigin: string;
}) {
  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <EmbedFrame {...props} />
    </div>
  );
}
