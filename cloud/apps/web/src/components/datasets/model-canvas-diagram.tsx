"use client";
import { useRef } from "react";
import { humanizeDatasetName } from "@/lib/datasets/labels";
import {
  FIELD_HEIGHT,
  FIELD_TOP,
  NODE_WIDTH,
  type CanvasLayout,
} from "@/lib/datasets/model-canvas";
import type { CanvasCamera } from "@/lib/datasets/canvas-camera";
import { tableNameOf } from "@hypequery/onboard-engine/table-ref";
import { sourceDatabase } from "./database-badge";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 3)}…` : text;

/**
 * The table a node reads. A source in another database (decision 0018) shows
 * the table name and a database pill at the right; a bare source is unchanged.
 */
function NodeSource({ source }: { source: string }) {
  const database = sourceDatabase(source);
  if (!database)
    return (
      <text x={16} y={44} className="fill-text-dim font-mono text-xs">
        <title>{source}</title>
        {clip(source, 39)}
      </text>
    );
  const label = clip(database, 16);
  // 10px monospace is about 6px a character.
  const width = label.length * 6 + 10;
  return (
    <>
      <text x={16} y={44} className="fill-text-dim font-mono text-xs">
        <title>{source}</title>
        {clip(tableNameOf(source), 26)}
      </text>
      <g data-database={database}>
        <title>{`Reads ${source} from the ${database} database`}</title>
        <rect
          x={NODE_WIDTH - 16 - width}
          y={32}
          width={width}
          height={16}
          rx={4}
          className="fill-bg-alt stroke-border"
        />
        <text
          x={NODE_WIDTH - 16 - width / 2}
          y={44}
          textAnchor="middle"
          className="fill-text-dim font-mono text-xs"
        >
          {label}
        </text>
      </g>
    </>
  );
}
export function ModelCanvasDiagram({
  layout,
  camera,
  selectedDataset,
  onSelect,
  onMove,
}: {
  layout: CanvasLayout;
  camera: CanvasCamera;
  selectedDataset?: string;
  onSelect: (dataset: string) => void;
  /** Drag a table by this much (canvas units); dragging a table never pans the canvas. */
  onMove?: (dataset: string, dx: number, dy: number) => void;
}) {
  const drag = useRef<{ id: number; name: string; x: number; y: number; moved: boolean } | null>(
    null,
  );
  const dragged = useRef(false);
  return (
    <svg
      role="group"
      aria-label={`${plural(layout.nodes.length, "dataset")} and ${plural(layout.edges.length, "relationship")}`}
      width="100%"
      height="100%"
      className="block select-none"
    >
      <g data-camera transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
        {layout.edges.map((edge) => {
          const active = edge.from === selectedDataset || edge.to === selectedDataset;
          return (
            <g key={edge.id} data-edge={edge.id}>
              <title>{`${edge.relationships.join(", ")}: ${edge.join} (${edge.cardinality.toLowerCase()})`}</title>
              <path
                d={edge.path}
                className={active ? "fill-none stroke-foreground" : "fill-none stroke-text-dim"}
                strokeWidth={active ? 2 : 1.5}
              />
              <rect
                x={edge.labelX - 54}
                y={edge.labelY - 18}
                width={108}
                height={24}
                rx={5}
                className="fill-bg stroke-border"
              />
              <text
                x={edge.labelX}
                y={edge.labelY - 3}
                textAnchor="middle"
                className="fill-text-dim font-mono text-xs"
              >
                {edge.cardinality === "Many to one" ? "many → one" : "one → one"}
              </text>
            </g>
          );
        })}
        {layout.nodes.map((node) => (
          <g
            key={node.name}
            role="button"
            tabIndex={0}
            aria-pressed={selectedDataset === node.name}
            aria-label={`${humanizeDatasetName(node.name)}: ${node.measures} measures, ${node.dimensions} dimensions. Select dataset.`}
            transform={`translate(${node.x} ${node.y})`}
            className={`${onMove ? "cursor-move" : "cursor-inherit"} outline-none [&:focus-visible>rect]:stroke-ring [&:hover>rect]:stroke-foreground/40`}
            onPointerDown={(event) => {
              if (!onMove || event.button !== 0) return;
              event.stopPropagation();
              dragged.current = false;
              drag.current = {
                id: event.pointerId,
                name: node.name,
                x: event.clientX,
                y: event.clientY,
                moved: false,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start || start.id !== event.pointerId || !onMove) return;
              const dx = event.clientX - start.x;
              const dy = event.clientY - start.y;
              if (!start.moved && Math.hypot(dx, dy) <= 4) return;
              start.moved = true;
              start.x = event.clientX;
              start.y = event.clientY;
              onMove(start.name, dx / camera.zoom, dy / camera.zoom);
            }}
            onPointerUp={(event) => {
              event.stopPropagation();
              dragged.current = drag.current?.moved ?? false;
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onClick={(event) => {
              event.stopPropagation();
              // A drag ends with a click; it moved the table, so it doesn't select it.
              if (dragged.current) {
                dragged.current = false;
                return;
              }
              onSelect(node.name);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(node.name);
              }
            }}
          >
            <rect
              width={NODE_WIDTH}
              height={node.height}
              rx={8}
              className={
                selectedDataset === node.name
                  ? "fill-bg stroke-foreground"
                  : "fill-bg stroke-border-strong"
              }
              strokeWidth={selectedDataset === node.name ? 2 : 1}
            />
            <text x={16} y={25} className="fill-foreground text-lg font-semibold">
              {humanizeDatasetName(node.name)}
            </text>
            <NodeSource source={node.source} />
            <path d={`M 0 56 H ${NODE_WIDTH}`} className="stroke-border" />
            {node.fields.map((field, index) => {
              const y = FIELD_TOP + index * FIELD_HEIGHT;
              return (
                <g key={`${field.kind}:${field.name}`} data-field={field.name}>
                  <title>{`${field.name} · ${field.type}${field.column ? ` · column: ${field.column}` : ""}${node.timeField === field.name ? " · time field" : ""}`}</title>
                  <text
                    x={16}
                    y={y}
                    className={
                      field.kind === "measure"
                        ? "fill-foreground font-mono text-xs"
                        : "fill-text-dim font-mono text-xs"
                    }
                  >
                    {field.kind === "measure" ? "Σ" : field.kind === "join" ? "↗" : "◇"}
                  </text>
                  <text x={36} y={y} className="fill-foreground font-mono text-xs">
                    {field.name.length > 23 ? `${field.name.slice(0, 20)}…` : field.name}
                  </text>
                  <text
                    x={NODE_WIDTH - 16}
                    y={y}
                    textAnchor="end"
                    className="fill-text-dim font-mono text-xs"
                  >
                    {field.type.length > 12 ? `${field.type.slice(0, 11)}…` : field.type}
                  </text>
                </g>
              );
            })}
            {!node.fields.length ? (
              <text x={16} y={FIELD_TOP} className="fill-text-dim text-xs">
                No fields defined
              </text>
            ) : null}
          </g>
        ))}
      </g>
    </svg>
  );
}
