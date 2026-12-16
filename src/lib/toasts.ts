import { Toast } from "@base-ui/react/toast";
import type { Task } from "@/lib/operations";

export const toastManager = Toast.createToastManager<Task>();

// One id for all waiting tasks: a second one updates the notice and does not stack.
export const WAITING_TOAST_ID = "waiting-for-overview";
