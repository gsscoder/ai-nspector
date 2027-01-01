// Tests of ModuleGraph.tsx: the reload of the relations, the focus ids of the cards and the marker ids.
import { render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";
import ModuleGraph from "@/components/ModuleGraph";
import { callsOf, deferred, mockCommands, queued } from "@/test/ipc";
import type { Module, ModuleRelation } from "@/types";

interface FlowProps {
  nodes: { id: string; data: object }[];
  nodeTypes: { module: ComponentType<{ data: object }> };
}

// The stub renders the real node cards without the layout engine of React Flow.
vi.mock("@xyflow/react", () => ({
  ReactFlow: ({ nodes, nodeTypes: { module: Card } }: FlowProps) => (
    <div>
      graph
      {nodes.map((n) => (
        <Card key={n.id} data={n.data} />
      ))}
    </div>
  ),
  Handle: () => null,
  Position: {},
}));

const moduleOf = (id: string): Module => ({ id, name: id, purpose: "", files: [] });

describe("ModuleGraph reload", () => {
  it("keeps the graph while the relations of the same modules load again", async () => {
    const first = deferred<ModuleRelation[]>();
    const second = deferred<ModuleRelation[]>();
    const calls = mockCommands({ module_relations: queued([first, second]) });
    first.resolve([{ from: "a", to: "b", count: 1 }]);
    const view = () => (
      <ModuleGraph
        repoRoot="/repo"
        projectId="p"
        modules={[moduleOf("a"), moduleOf("b")]}
        checked={new Set()}
        statuses={new Map()}
        changed={new Map()}
        onOpenModule={() => {}}
        onCheck={() => {}}
        onOpenReport={() => {}}
      />
    );
    const { rerender } = render(view());
    await screen.findByText("graph");
    rerender(view());
    await waitFor(() => expect(callsOf(calls, "module_relations")).toHaveLength(2));
    screen.getByText("graph");
  });
});

const graph = (repoRoot: string) => (
  <ModuleGraph
    repoRoot={repoRoot}
    projectId="p"
    modules={[moduleOf("a"), moduleOf("b")]}
    checked={new Set()}
    statuses={new Map()}
    changed={new Map()}
    onOpenModule={() => {}}
    onCheck={() => {}}
    onOpenReport={() => {}}
  />
);

describe("ModuleGraph ids", () => {
  const relations = () => [{ from: "a", to: "b", count: 1 }];

  it("gives each graph card the focus id of its module", async () => {
    // the focus returns to the card after a visit of the module
    mockCommands({ module_relations: relations });
    const { container } = render(graph("/focus"));
    await screen.findByText("graph");
    const ids = Array.from(container.querySelectorAll("[data-focus-id]"), (el) => el.getAttribute("data-focus-id"));
    expect(ids).toEqual(["module:a", "module:b"]);
  });

  it("gives two mounted graphs different marker ids", async () => {
    // marker ids are document-wide, and a marker in a hidden graph does not paint
    mockCommands({ module_relations: relations });
    const { container } = render(
      <>
        {graph("/one")}
        {graph("/two")}
      </>,
    );
    await waitFor(() => expect(screen.getAllByText("graph")).toHaveLength(2));
    const ids = Array.from(container.querySelectorAll("marker"), (el) => el.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });
});
