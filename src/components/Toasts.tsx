import { Toast } from "@base-ui/react/toast";
import { Clock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { removeOperation, useOperationRunning, type Task } from "@/lib/operations";
import { toastManager } from "@/lib/toasts";

function WaitingToast({ toast, onOpenTask }: { toast: Toast.Root.ToastObject<Task>; onOpenTask: (task: Task) => void }) {
  const { close } = Toast.useToastManager();
  const task = toast.data;
  const overviewRunning = useOperationRunning(`overview:${task?.repoRoot}`);
  return (
    <Toast.Root
      toast={toast}
      swipeDirection={[]}
      className="pointer-events-auto flex items-center gap-2 rounded-lg bg-popover py-2 pr-2 pl-3 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 transition-[opacity,translate] duration-150 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
    >
      <Clock className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />
      <Toast.Title className="min-w-0 flex-1">Analysis starts when the repo overview is ready.</Toast.Title>
      {task && !overviewRunning && (
        <Toast.Action
          render={<Button variant="outline" size="sm" />}
          onClick={() => {
            close(toast.id);
            onOpenTask(task);
          }}
        >
          Create overview
        </Toast.Action>
      )}
      {task && (
        // the notice then closes, or points to the next waiting analysis
        <Button variant="ghost" size="sm" onClick={() => removeOperation(task.id)}>
          Cancel analysis
        </Button>
      )}
      <Toast.Close render={<Button variant="ghost" size="icon-xs" />} aria-label="Dismiss">
        <X />
      </Toast.Close>
    </Toast.Root>
  );
}

function ToastList({ onOpenTask }: { onOpenTask: (task: Task) => void }) {
  const { toasts } = Toast.useToastManager<Task>();
  return toasts.map((toast) => <WaitingToast key={toast.id} toast={toast} onOpenTask={onOpenTask} />);
}

// No portal: the viewport stays in the content column, so a toast never covers the Tasks pane.
export default function Toasts({ onOpenTask }: { onOpenTask: (task: Task) => void }) {
  return (
    <Toast.Provider toastManager={toastManager}>
      <Toast.Viewport className="pointer-events-none absolute inset-x-4 bottom-4 z-40 mx-auto max-w-lg">
        <ToastList onOpenTask={onOpenTask} />
      </Toast.Viewport>
    </Toast.Provider>
  );
}
