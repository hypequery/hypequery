"use client";

import { useEffect, useState } from "react";

/** Tells a host when an editor's content differs from what it opened with. */
export function useDirty(content: unknown, onDirty: ((dirty: boolean) => void) | undefined) {
  const now = JSON.stringify(content);
  const [opened] = useState(now);
  const dirty = now !== opened;
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
}
