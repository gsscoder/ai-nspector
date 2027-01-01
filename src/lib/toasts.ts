import { Toast } from "@base-ui/react/toast";
import type { Task } from "@/lib/operations";

export type ToastData =
  | { kind: "waiting"; task: Task }
  | { kind: "failed" | "nothingFound"; title: string; detail: string };

export const toastManager = Toast.createToastManager<ToastData>();

// One id for all waiting tasks: a second one updates the notice and does not stack.
export const WAITING_TOAST_ID = "waiting-for-overview";
