import RepoScreen from "@/components/RepoScreen";
import StartScreen from "@/components/StartScreen";
import type { UiChange, Workspace } from "@/lib/workspaces";
import type { ModulesFile, Repo } from "@/types";

export default function RepoView({
  workspaces,
  activeRoot,
  onOpen,
  onNavigate,
  onUiChange,
  onModules,
  onOpenOverviewDialog,
}: {
  workspaces: Workspace[];
  activeRoot: string | undefined;
  onOpen: (repo: Repo) => void;
  onNavigate: (root: string, projectId?: string, moduleId?: string) => void;
  onUiChange: (root: string, change: UiChange) => void;
  onModules: (root: string, projectId: string, modules: ModulesFile | null) => void;
  onOpenOverviewDialog: () => void;
}) {
  return (
    <>
      {workspaces.map((workspace) => (
        <div key={workspace.repo.root} hidden={workspace.repo.root !== activeRoot} className="h-full">
          <RepoScreen
            workspace={workspace}
            onNavigate={(projectId, moduleId) => onNavigate(workspace.repo.root, projectId, moduleId)}
            onUiChange={(change) => onUiChange(workspace.repo.root, change)}
            onModules={onModules}
            onOpenOverviewDialog={onOpenOverviewDialog}
          />
        </div>
      ))}
      {activeRoot === undefined && <StartScreen onOpen={onOpen} />}
    </>
  );
}
