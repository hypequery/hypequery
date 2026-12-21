"use client";
import { createContext, useContext, useState } from "react";
import { iconSources, type EmbedIcon } from "../theme";
import { HypequeryMark } from "./hypequery-mark";
import { cn } from "./utils";

/** The host's assistant icon (`EmbedTheme.icon`); unset in the app's own app. */
export const AssistantIconContext = createContext<EmbedIcon | undefined>(undefined);

/**
 * The assistant's mark: the host's icon when it set one, otherwise hypequery's.
 * A light/dark pair switches with the color scheme in CSS, so `setTheme`
 * needs no reload. `working` pulses a custom icon (hypequery's mark blinks).
 * Returns null for `"none"`.
 */
export function AssistantMark({
  className,
  working = false,
}: {
  className?: string;
  working?: boolean;
}) {
  const sources = iconSources(useContext(AssistantIconContext));
  // An image that fails to load (a typo, or an origin the frame's CSP refuses)
  // falls back to hypequery's mark rather than a broken image.
  const [failed, setFailed] = useState<string | null>(null);
  if (sources === "none") return null;
  const key = sources ? `${sources.light}\n${sources.dark}` : null;
  if (!sources || failed === key) return <HypequeryMark blinking={working} className={className} />;
  const image = (src: string, scheme: string) => (
    // A plain image: the package runs outside Next.js, so `next/image` doesn't apply.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={scheme}
      src={src}
      alt=""
      aria-hidden
      draggable={false}
      referrerPolicy="no-referrer"
      data-scheme-icon={scheme}
      onError={() => setFailed(key)}
      className={cn(
        "w-auto max-w-[3em] shrink-0 object-contain",
        working && "animate-pulse motion-reduce:animate-none",
        className,
      )}
    />
  );
  return sources.light === sources.dark ? (
    image(sources.light, "both")
  ) : (
    <>
      <span className="contents dark:hidden">{image(sources.light, "light")}</span>
      <span className="hidden dark:contents">{image(sources.dark, "dark")}</span>
    </>
  );
}
