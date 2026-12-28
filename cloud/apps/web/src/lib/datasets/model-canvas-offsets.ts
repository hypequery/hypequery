import { NODE_WIDTH, PADDING, edgeGeometry, type CanvasLayout } from "./model-canvas";

/** Where the member dragged each table, relative to the automatic layout. */
export type NodeOffsets = Readonly<Record<string, { readonly x: number; readonly y: number }>>;

/** The automatic layout with dragged tables moved, and their joins re-routed. */
export function withNodeOffsets(layout: CanvasLayout, offsets: NodeOffsets): CanvasLayout {
  if (!Object.keys(offsets).length) return layout;
  const nodes = layout.nodes.map((node) => {
    const offset = offsets[node.name];
    return offset ? { ...node, x: node.x + offset.x, y: node.y + offset.y } : node;
  });
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const edges = layout.edges.map((edge) => ({
    ...edge,
    ...edgeGeometry(byName.get(edge.from)!, byName.get(edge.to)!, edge.fromKey, edge.toKey),
  }));
  const right = Math.max(layout.width, ...nodes.map((node) => node.x + NODE_WIDTH + PADDING));
  const bottom = Math.max(layout.height, ...nodes.map((node) => node.y + node.height + PADDING));
  return { nodes, edges, width: right, height: bottom };
}

/** Offsets read back from storage: only tables with finite x and y; anything else is no offsets. */
export function parseNodeOffsets(text: string | null): NodeOffsets {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, offset]) =>
          typeof offset === "object" &&
          offset !== null &&
          Number.isFinite((offset as { x?: unknown }).x) &&
          Number.isFinite((offset as { y?: unknown }).y),
      ),
    ) as NodeOffsets;
  } catch {
    return {};
  }
}
