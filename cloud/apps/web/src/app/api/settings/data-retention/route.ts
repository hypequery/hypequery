import { NextResponse } from "next/server";
import { z } from "zod";

import { CUSTOM_RETENTION_NOT_IN_PLAN } from "@/ee/data-retention/access";
import { saveCustomRetention } from "@/ee/data-retention/save";
import { userActor } from "@/lib/audit/events";
import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { RETENTION_PERIODS, type RetentionKey } from "@/lib/retention/periods";
import { changeRetention, setsCustomPeriod } from "@/lib/retention/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const error = (message: string, status: number, more: Record<string, unknown> = {}) =>
  NextResponse.json({ error: message, ...more }, { status, headers: noStoreHeaders });

/** Null returns the period to its default. */
const days = (key: RetentionKey) =>
  z
    .number()
    .int()
    .min(RETENTION_PERIODS[key].minDays)
    .max(RETENTION_PERIODS[key].maxDays)
    .nullable()
    .optional();
const bodySchema = z
  .object({
    requestLogs: days("requestLogs"),
    chats: days("chats"),
    auditLog: days("auditLog"),
    /** The member was told that a shorter period deletes data, and agreed. */
    confirmDeletion: z.boolean().default(false),
  })
  .strict();

/** Settings › Data retention: how long the member's own organisation keeps its history. */
export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) return error("Invalid request origin.", 403);
  const context = await getOrganizationRequestContext(request);
  if (!context) return error("Select an organisation to continue.", 401);
  if (!can(context.membership.role, "organization:manage"))
    return error("Your role cannot change data retention.", 403);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return error("Enter whole days within the range shown.", 400);

  const { confirmDeletion, ...changes } = parsed.data;
  const input = {
    organizationId: context.organization.id,
    actor: userActor(context.session.user.id),
    changes,
    confirmed: confirmDeletion,
  };
  // Returning to a default needs no licence: it must stay possible after one ends.
  const result = setsCustomPeriod(changes)
    ? await saveCustomRetention(input)
    : await changeRetention(input);
  switch (result.status) {
    case "not-in-plan":
      return error(CUSTOM_RETENTION_NOT_IN_PLAN, 402);
    case "unconfirmed":
      return error("This permanently deletes older data. Confirm to continue.", 409, {
        shortened: result.shortened,
      });
    case "saved":
      return NextResponse.json({ settings: result.settings }, { headers: noStoreHeaders });
  }
}
