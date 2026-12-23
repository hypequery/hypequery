/** How an added, modified or removed change looks on Review & publish. */
export const CHANGE_STYLES = {
  added: {
    symbol: "+",
    tone: "bg-success/10 text-emerald-800 dark:text-emerald-300",
    label: "added",
  },
  modified: {
    symbol: "~",
    tone: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
    label: "modified",
  },
  removed: { symbol: "−", tone: "bg-destructive/10 text-destructive", label: "removed" },
} as const;
