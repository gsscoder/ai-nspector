import { Toast } from "@base-ui/react/toast";
import { CircleAlert, Clock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { removeOperation, useOperationRunning, type Task } from "@/lib/operations";
import { toastManager, type ToastData } from "@/lib/toasts";

const TOAST_CLASS =
  "pointer-events-auto flex gap-2 rounded-lg bg-popover py-2 pr-2 pl-3 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 transition-[opacity,translate] duration-150 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none";

function DismissButton() {
  return (
    <Toast.Close render={<Button variant="ghost" size="icon-xs" />} aria-label="Dismiss">
      <X />
    </Toast.Close>
  );
}

function FailedToast({ toast, title, error }: { toast: Toast.Root.ToastObject<ToastData>; title: string; error: string }) {
  return (
    <Toast.Root toast={toast} swipeDirection={[]} className={`${TOAST_CLASS} items-start`}>
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <Toast.Title className="font-medium">{title}</Toast.Title>
        <Toast.Description className="line-clamp-4 break-words text-muted-foreground">{error}</Toast.Description>
      </div>
      <DismissButton />
    </Toast.Root>
  );
}

interface WaitingToastProps {
  toast: Toast.Root.ToastObject<ToastData>;
  task: Task | undefined;
  onOpenTask: (task: Task) => void;
}

function WaitingToast({ toast, task, onOpenTask }: WaitingToastProps) {
  const { close } = Toast.useToastManager();
  const overviewRunning = useOperationRunning(`overview:${task?.repoRoot}`);
  return (
    <Toast.Root
      toast={toast}
      swipeDirection={[]}
      className={`${TOAST_CLASS} items-center`}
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
      <DismissButton />
    </Toast.Root>
  );
}

function ToastList({ onOpenTask }: { onOpenTask: (task: Task) => void }) {
  const { toasts } = Toast.useToastManager<ToastData>();
  return toasts.map((toast) => {
    const { data } = toast;
    if (data?.kind === "failed") {
      return <FailedToast key={toast.id} toast={toast} title={data.title} error={data.error} />;
    }
    return <WaitingToast key={toast.id} toast={toast} task={data?.task} onOpenTask={onOpenTask} />;
  });
}

// No portal: the viewport stays in the content column, so a toast never covers the Tasks pane.
export default function Toasts({ onOpenTask }: { onOpenTask: (task: Task) => void }) {
  return (
    <Toast.Provider toastManager={toastManager}>
      <Toast.Viewport className="pointer-events-none absolute right-4 bottom-4 z-40 flex w-[min(32rem,calc(100%-2rem))] flex-col gap-2">
        <ToastList onOpenTask={onOpenTask} />
      </Toast.Viewport>
    </Toast.Provider>
  );
}
