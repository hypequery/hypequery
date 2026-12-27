import "@hypequery/embed/internal/styles.css";
import type { ReactNode } from "react";

/** The dev previews render the app's internal components, which need their styles. */
export default function PreviewLayout({ children }: { children: ReactNode }) {
  return children;
}
