import "@hypequery/embed/internal/styles.css";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { embedApiOrigin } from "@/lib/embed-settings/hosted-embed";
import { embedFrameEndpointSlug } from "@/lib/embed-settings/frame-policy";
import { HostedEmbed } from "./hosted-embed";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Analytics",
  robots: { index: false, follow: false },
};

/**
 * The hosted embed: the SDK in an iframe on the customer's pages.
 * Middleware already sent this path's enforced CSP, with `frame-ancestors`
 * from the project's allowed origins; the page passes the same list to
 * the bridge, which talks only to the page framing it, if it's one of them.
 * Nothing secret is here: the end user's token arrives over the bridge.
 */
export default async function EmbedPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (embedFrameEndpointSlug(`/embed/${slug}`) !== slug) notFound();
  const origins = await (
    await import("@/lib/embed-settings/allowed-origins")
  ).allowedOrigins.get(slug);
  if (origins === null) notFound();
  return <HostedEmbed allowedOrigins={origins} apiOrigin={embedApiOrigin(slug)} />;
}
