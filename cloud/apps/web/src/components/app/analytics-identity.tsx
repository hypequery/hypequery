"use client";

import { useEffect } from "react";
import { identifyUser } from "@/lib/analytics/browser";

/**
 * Tells product analytics who is signed in, from the layouts that already
 * resolved the session. IDs only (lib/analytics/browser.ts).
 */
export function AnalyticsIdentity({
  userId,
  organizationId,
  role,
}: {
  userId: string;
  organizationId?: string;
  role?: string;
}) {
  useEffect(() => {
    identifyUser({ userId, organizationId, role });
  }, [userId, organizationId, role]);
  return null;
}
