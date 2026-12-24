import { useContext } from "react";
import RepoScreen from "@/components/RepoScreen";
import StartScreen from "@/components/StartScreen";
import { CoveredContext } from "@/lib/fsChanges";
import type { UiChange, Workspace } from "@/lib/workspaces";
import type { ModulesFile, Repo } from "@/types";

export default function RepoView({
  workspaces,
  activeRoot,
  onOpen,
  onNavigate,
  onUiChange,
  onModules,
}: {
  workspaces: Workspace[];
  activeRoot: string | undefined;
  onOpen: (repo: Repo) => void;
  onNavigate: (root: string, projectId?: string, moduleId?: string) => void;
  onUiChange: (root: string, change: UiChange) => void;
  onModules: (root: string, projectId: string, modules: ModulesFile | null) => void;
}) {
  const covered = useContext(CoveredContext);
  return (
    <>
      {workspaces.map((workspace) => (
        <div key={workspace.repo.root} hidden={workspace.repo.root !== activeRoot} className="h-full">
          <CoveredContext.Provider value={covered || workspace.repo.root !== activeRoot}>
            <RepoScreen
              workspace={workspace}
              onNavigate={(projectId, moduleId) => onNavigate(workspace.repo.root, projectId, moduleId)}
              onUiChange={(change) => onUiChange(workspace.repo.root, change)}
              onModules={onModules}
            />
          </CoveredContext.Provider>
        </div>
      ))}
      {activeRoot === undefined && <StartScreen onOpen={onOpen} />}
    </>
  );
}
