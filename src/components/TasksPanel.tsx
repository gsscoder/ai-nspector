import { useEffect, useState } from "react";
import { BrushCleaning } from "lucide-react";
import TaskCard from "@/components/TaskCard";
import { Button } from "@/components/ui/button";
import {
  clearOlderOperations,
  isBusy,
  markStartsSeen,
  markTasksSeen,
  MAX_UNCLEARED_TASKS,
  useOperations,
  type Task,
} from "@/lib/operations";
import { usePaneShown } from "@/lib/marks";

export default function TasksPanel({ onOpenTask }: { onOpenTask: (task: Task) => void }) {
  const tasks = useOperations();
  const anyRunning = tasks.some((t) => t.state.kind === "running");
  const finishedCount = tasks.filter((t) => !isBusy(t)).length;
  const [now, setNow] = useState(() => Date.now());
  const paneShown = usePaneShown();

  // the pane shows its tasks, so they give no mark
  useEffect(() => {
    markStartsSeen();
    markTasksSeen();
  }, [tasks]);

  useEffect(() => {
    if (!anyRunning) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  return (
    <>
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">Tasks</h2>
        {tasks.length > 0 && (
          <>
            <span className="text-xs text-muted-foreground tabular-nums">{tasks.length}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-1 text-muted-foreground"
              aria-label="Clear older tasks"
              title="Clear older tasks"
              data-focus-id="tasks:clear"
              disabled={finishedCount <= MAX_UNCLEARED_TASKS}
              onClick={clearOlderOperations}
            >
              <BrushCleaning />
            </Button>
          </>
        )}
      </div>
      {tasks.length === 0 ? (
        <p className="px-4 text-sm text-muted-foreground">No tasks yet</p>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
          {tasks.map((task) => (
            <TaskCard key={task.id} task={task} now={now} onOpen={onOpenTask} paneShown={paneShown} />
          ))}
        </ul>
      )}
    </>
  );
}
