// Test of the reload of the relations in ModuleGraph.tsx.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ModuleGraph from "@/components/ModuleGraph";
import { callsOf, deferred, mockCommands, queued } from "@/test/ipc";
import type { Module, ModuleRelation } from "@/types";

vi.mock("@xyflow/react", () => ({ ReactFlow: () => <div>graph</div>, Handle: () => null, Position: {} }));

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
        disabled={false}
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
