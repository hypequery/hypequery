import { z } from "zod";
import { timezoneSchema } from "./timezone";

/**
 * Funnels and retention as saved analyses (AN-V3, RFC 0027).
 *
 * An event tile holds the operation the dataset's events route runs, without
 * its dataset (the tile names that, as a dataset tile does). The renderer
 * only reads the shape it draws; the gateway, and Core's validators behind
 * it, decide whether an operation is valid against the published contract, so
 * this schema is deliberately shallow: the kind, the RFC's top-level fields,
 * and a size bound. Nothing in it executes.
 *
 * Event tiles live beside the document's dataset tiles (`eventTiles`) rather
 * than among them, so every reader of `tiles` keeps its dataset-query type.
 */

export const MAX_EVENT_TILES = 12;
/** The largest stored operation: ten steps of ten conditions fit easily. */
const MAX_OPERATION_BYTES = 16 * 1024;

/**
 * How much room an event tile takes, as a dataset tile's `layout` reads: `w`
 * columns of four, `h` 1 or 2. Declared here, not imported, because
 * `document.ts` imports this file.
 */
const layoutSchema = z
  .object({
    w: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    h: z.union([z.literal(1), z.literal(2)]).optional(),
  })
  .strict();

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const predicates = z.array(z.record(z.string(), z.unknown())).min(1).max(100);
const where = z.object({ where: z.array(z.record(z.string(), z.unknown())).min(1).max(10) });
const shared = {
  filters: predicates,
  entity: identifier.optional(),
  breakdown: z.array(identifier).min(1).max(3).optional(),
  breakdownLimit: z.number().int().min(1).max(100).optional(),
  timezone: timezoneSchema.optional(),
};

/** A funnel or retention operation as a tile or answer keeps it: everything but `dataset`. */
export const eventOperationSchema = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("funnel"),
        steps: z
          .array(z.object({ name: identifier, where: where.shape.where }).strict())
          .min(2)
          .max(10),
        window: z.string().regex(/^[1-9][0-9]* (second|minute|hour|day|week)$/),
        order: z.enum(["strict", "any"]).optional(),
        by: z.enum(["day", "week", "month"]).optional(),
        ...shared,
      })
      .strict(),
    z
      .object({
        kind: z.literal("retention"),
        start: where.strict(),
        return: where.strict(),
        grain: z.enum(["day", "week", "month"]),
        periods: z.number().int().min(1).max(52),
        ...shared,
      })
      .strict(),
  ])
  .refine(
    (operation) =>
      new TextEncoder().encode(JSON.stringify(operation)).byteLength <= MAX_OPERATION_BYTES,
    "The operation is too large.",
  );

export type EventOperation = z.infer<typeof eventOperationSchema>;
export type FunnelOperation = Extract<EventOperation, { kind: "funnel" }>;
export type RetentionOperation = Extract<EventOperation, { kind: "retention" }>;

/** What an answer card or tile keeps of a funnel or retention: its operation. */
export type EventAnalysis = { readonly operation: EventOperation };
/** Canonical public name for an event-based answer payload. */
export type EventAnswer = EventAnalysis;

export const eventTileSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    title: z.string().trim().min(1).max(120),
    /** The tile shows without its title, which still names it, e.g. to screen readers. */
    hideTitle: z.boolean().optional(),
    dataset: identifier,
    operation: eventOperationSchema,
    layout: layoutSchema.optional(),
  })
  .strict();

export type EventTile = z.infer<typeof eventTileSchema>;

/** The `eventTiles` member of an analysis document (`document.ts`). */
export const eventTilesSchema = z.array(eventTileSchema).max(MAX_EVENT_TILES);

/** A fresh tile id, unique among the document's tiles of both kinds. */
function freshId(taken: ReadonlySet<string>): string {
  for (let attempt = 0; ; attempt += 1) {
    const id = `event-${Math.random().toString(36).slice(2, 10)}`;
    if (!taken.has(id) || attempt > 20) return id;
  }
}

/** The document with one more event tile at the end. */
export function withEventTile<
  D extends {
    readonly tiles: readonly { readonly id: string }[];
    readonly eventTiles?: readonly EventTile[] | undefined;
  },
>(document: D, tile: Omit<EventTile, "id">): D {
  const current = document.eventTiles ?? [];
  const taken = new Set([...document.tiles, ...current].map((item) => item.id));
  return { ...document, eventTiles: [...current, { ...tile, id: freshId(taken) }] };
}

/** The document with one event tile changed in place; a tile it no longer has is left out. */
export function withEventTileChanged<
  D extends { readonly eventTiles?: readonly EventTile[] | undefined },
>(document: D, tileId: string, tile: Omit<EventTile, "id">): D {
  if (!document.eventTiles?.some((item) => item.id === tileId)) return document;
  return {
    ...document,
    eventTiles: document.eventTiles.map((item) =>
      item.id === tileId ? { ...tile, id: tileId } : item,
    ),
  };
}

/** The document without one event tile. */
export function withoutEventTile<
  D extends { readonly eventTiles?: readonly EventTile[] | undefined },
>(document: D, tileId: string): D {
  const rest = (document.eventTiles ?? []).filter((tile) => tile.id !== tileId);
  const { eventTiles: _dropped, ...others } = document;
  void _dropped;
  return (rest.length ? { ...others, eventTiles: rest } : others) as D;
}
