import { useId } from "react";
import { cn } from "./utils";

/**
 * The hypequery logo mark: the primary colour in light mode, the text colour in
 * dark mode.
 * `blinking` blinks the eyes every few seconds, e.g. while the assistant works;
 * reduced motion keeps them open.
 */
export function HypequeryMark({
  className,
  blinking = false,
  title,
}: {
  className?: string;
  blinking?: boolean;
  /** An accessible name; without one the mark is decorative. */
  title?: string;
}) {
  // Each mark needs its own mask id, or several on a page would share one.
  const mask = `hypequery-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg
      viewBox="0 0 32 36"
      fill="none"
      className={cn("shrink-0 text-primary dark:text-foreground", className)}
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
    >
      <defs>
        <mask
          id={mask}
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          width="32"
          height="36"
          style={{ maskType: "luminance" }}
        >
          <rect width="32" height="36" fill="white" />
          <g
            fill="black"
            className={
              blinking
                ? "origin-center animate-[hypequery-blink_5s_linear_infinite] [transform-box:fill-box] motion-reduce:animate-none"
                : undefined
            }
          >
            <rect x="14" y="20.5" width="3.5" height="5" rx="1.75" />
            <rect x="23" y="20.5" width="3.5" height="5" rx="1.75" />
          </g>
        </mask>
      </defs>
      <path
        fill="currentColor"
        mask={`url(#${mask})`}
        d="M5 17H11V13A3 3 0 0 1 14 10H21V6A3 3 0 0 1 24 3H27A3 3 0 0 1 30 6V30A3 3 0 0 1 27 33H5A3 3 0 0 1 2 30V20A3 3 0 0 1 5 17Z"
      />
    </svg>
  );
}
