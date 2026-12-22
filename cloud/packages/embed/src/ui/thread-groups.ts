const TITLE_LENGTH = 60;

/** A title from the first message: its first line, cut at a word near 60 characters. */
export function threadTitle(message: string) {
  const line = message.trim().split("\n")[0]!.replace(/\s+/g, " ");
  if (line.length <= TITLE_LENGTH) return line || "New chat";
  const cut = line.slice(0, TITLE_LENGTH);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Sidebar sections, newest first, by the chat's last activity in local time. */
export const THREAD_GROUPS = [
  "Pinned",
  "Today",
  "Yesterday",
  "Previous 7 days",
  "Previous 30 days",
  "Older",
] as const;
export type ThreadGroup = (typeof THREAD_GROUPS)[number];

export function threadGroup(lastActivityAt: Date, now = new Date()): ThreadGroup {
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round(
    (startOfDay(now).getTime() - startOfDay(lastActivityAt).getTime()) / 86_400_000,
  );
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  return "Older";
}

/**
 * Chats matching the search, grouped and in order; empty groups are left out.
 * Pinned chats come first, latest pin first, and only there.
 */
export function groupThreads<
  T extends { title: string; lastActivityAt: string; pinnedAt?: string | null },
>(threads: readonly T[], search: string, now = new Date()) {
  const query = search.trim().toLowerCase();
  const matching = threads.filter((thread) => !query || thread.title.toLowerCase().includes(query));
  const pinned = matching
    .filter((thread) => thread.pinnedAt)
    .sort((a, b) => b.pinnedAt!.localeCompare(a.pinnedAt!));
  return THREAD_GROUPS.map((group) => ({
    group,
    threads:
      group === "Pinned"
        ? pinned
        : matching.filter(
            (thread) =>
              !thread.pinnedAt && threadGroup(new Date(thread.lastActivityAt), now) === group,
          ),
  })).filter((section) => section.threads.length > 0);
}
