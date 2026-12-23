import "@xyflow/react/dist/style.css";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import dagre from "dagre";
import { Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { Network } from "lucide-react";
import { moduleRelations } from "@/api";
import ModuleCard, { ModuleCardGrid, type ModuleSelection } from "@/components/ModuleCard";
import type { Module, ModuleRelation, ModuleReport } from "@/types";

const NODE_WIDTH = 240; // w-60
const NODE_HEIGHT = 128; // h-32
const DIMMED_OPACITY = 0.2;
const HIDDEN_HANDLE: CSSProperties = { visibility: "hidden" };

interface ModuleNodeData extends Record<string, unknown> {
  module: Module;
  dimmed: boolean;
  checked: boolean;
  disabled: boolean;
  status?: ModuleReport["status"];
  changed?: number;
  onOpen: () => void;
  onCheck: () => void;
  onOpenReport: () => void;
}

type ModuleNode = Node<ModuleNodeData, "module">;

function ModuleNodeCard({ data: { module, dimmed, checked, disabled, status, changed, onOpen, onCheck, onOpenReport } }: NodeProps<ModuleNode>) {
  return (
    <>
      <Handle type="target" position={Position.Top} style={HIDDEN_HANDLE} />
      <div style={{ opacity: dimmed ? DIMMED_OPACITY : 1 }}>
        <ModuleCard
          compact
          className="h-32 w-60 nopan"
          module={module}
          checked={checked}
          disabled={disabled}
          status={status}
          changed={changed}
          onOpen={onOpen}
          onCheck={onCheck}
          onOpenReport={onOpenReport}
        />
      </div>
      <Handle type="source" position={Position.Bottom} style={HIDDEN_HANDLE} />
    </>
  );
}

const nodeTypes = { module: ModuleNodeCard };

// Importers end up on top, the modules they import below.
function layoutPositions(modules: Module[], relations: ModuleRelation[]) {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "TB", nodesep: 40, ranksep: 80 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const m of modules) graph.setNode(m.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const r of relations) graph.setEdge(r.from, r.to);
  dagre.layout(graph);
  return new Map(modules.map((m) => [m.id, graph.node(m.id)]));
}

function Graph({
  relations,
  modules,
  onOpenModule,
  checked,
  disabled,
  statuses,
  changed,
  onCheck,
  onOpenReport,
}: ModuleSelection & { relations: ModuleRelation[] }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const positions = useMemo(() => layoutPositions(modules, relations), [modules, relations]);

  const nodes = useMemo(() => {
    const linked = new Set([hovered]);
    for (const r of relations) {
      if (r.from === hovered) linked.add(r.to);
      if (r.to === hovered) linked.add(r.from);
    }
    return modules.map<ModuleNode>((m) => {
      const position = positions.get(m.id);
      return {
        id: m.id,
        type: "module",
        position: { x: (position?.x ?? 0) - NODE_WIDTH / 2, y: (position?.y ?? 0) - NODE_HEIGHT / 2 },
        // React Flow hides a new node object until it measures it. On hover that causes a mouse leave and a flicker loop.
        measured: { width: NODE_WIDTH, height: NODE_HEIGHT },
        data: {
          module: m,
          dimmed: hovered !== null && !linked.has(m.id),
          checked: checked.has(m.id),
          disabled,
          status: statuses.get(m.id),
          changed: changed?.get(m.id),
          onOpen: () => onOpenModule(m.id),
          onCheck: () => onCheck(m.id),
          onOpenReport: () => onOpenReport(m.id),
        },
      };
    });
  }, [modules, relations, positions, hovered, checked, disabled, statuses, changed, onOpenModule, onCheck, onOpenReport]);

  const edges = useMemo(() => {
    const pairs = new Set(relations.map((r) => `${r.from}>${r.to}`));
    return relations.map<Edge>((r) => {
      const cyclic = pairs.has(`${r.to}>${r.from}`);
      return {
        id: `${r.from}>${r.to}`,
        source: r.from,
        target: r.to,
        markerEnd: cyclic ? "graph-arrow-cycle" : "graph-arrow",
        style: {
          stroke: cyclic ? "var(--destructive)" : "var(--muted-foreground)",
          strokeWidth: Math.min(1 + Math.log2(r.count), 5),
          opacity: hovered === null || r.from === hovered || r.to === hovered ? 1 : DIMMED_OPACITY,
        },
      };
    });
  }, [relations, hovered]);

  return (
    <div className="relative min-h-96 flex-1 overflow-hidden rounded-xl border">
      <svg className="absolute size-0" aria-hidden>
        <defs>
          {[
            ["graph-arrow", "var(--muted-foreground)"],
            ["graph-arrow-cycle", "var(--destructive)"],
          ].map(([id, fill]) => (
            <marker
              key={id}
              id={id}
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerWidth="10"
              markerHeight="10"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10z" style={{ fill }} />
            </marker>
          ))}
        </defs>
      </svg>
      <div className="absolute inset-0">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          minZoom={0.1}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          style={{ background: "transparent" }}
          onNodeMouseEnter={(_, node) => setHovered(node.id)}
          onNodeMouseLeave={() => setHovered(null)}
        />
      </div>
    </div>
  );
}

export default function ModuleGraph({
  repoRoot,
  projectId,
  ...selection
}: ModuleSelection & { repoRoot: string; projectId: string }) {
  const { modules } = selection;
  // The result stays during a reload of the same module set, so a save does not reset the graph.
  const moduleSet = modules.map((m) => m.id).join("\0");
  const [loaded, setLoaded] = useState<{ moduleSet: string; relations: ModuleRelation[] | null; error: string | null }>();
  const current = loaded?.moduleSet === moduleSet ? loaded : undefined;
  const relations = current?.relations ?? null;
  const error = current?.error ?? null;

  useEffect(() => {
    let stale = false;
    moduleRelations(repoRoot, projectId)
      .then((r) => !stale && setLoaded({ moduleSet, relations: r, error: null }))
      .catch((e) => !stale && setLoaded({ moduleSet, relations: null, error: String(e) }));
    return () => {
      stale = true;
    };
  }, [repoRoot, projectId, modules, moduleSet]);

  if (!error && relations && relations.length > 0)
    return <Graph relations={relations} {...selection} />;
  // Without edges there is no graph to lay out: the cards keep selection and status badges usable.
  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : (
        <div className="flex items-center gap-2">
          {relations ? <Network className="size-4 text-muted-foreground/60" /> : <span className="spinner" />}
          <span role="status" className="text-sm text-muted-foreground">
            {relations ? "No relations found" : "Loading relations…"}
          </span>
        </div>
      )}
      <ModuleCardGrid {...selection} />
    </div>
  );
}
