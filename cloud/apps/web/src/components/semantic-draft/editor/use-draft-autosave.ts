"use client";
import { useEffect, useRef } from "react";

/** Revalidate each candidate before scheduling; never flush invalid inputs on unmount. */
export function useDraftAutosave({
  ready,
  changeKey,
  save,
}: {
  ready: boolean;
  changeKey: string;
  save: () => Promise<void>;
}) {
  const latestSave = useRef(save);
  useEffect(() => {
    latestSave.current = save;
  }, [save]);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => void latestSave.current(), 750);
    return () => window.clearTimeout(timer);
  }, [ready, changeKey]);
}
