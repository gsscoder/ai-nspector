import type { ReactNode } from "react";
import { ArrowRight, Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const TONES = {
  warning: {
    box: "border-amber-700/20 bg-amber-500/15 text-amber-800 dark:border-amber-300/20 dark:text-amber-300",
    button:
      "hover:bg-amber-500/20 hover:text-amber-800 dark:hover:bg-amber-500/20 dark:hover:text-amber-300",
  },
  error: {
    box: "border-destructive/20 bg-destructive/10 text-destructive dark:bg-destructive/20",
    button: "hover:bg-destructive/20 hover:text-destructive dark:hover:bg-destructive/30 dark:hover:text-destructive",
  },
};

export default function Notice({
  children,
  tone,
  action,
  onDismiss,
}: {
  children: ReactNode;
  tone: keyof typeof TONES;
  // goes to the place that the text is about
  action?: { label: string; run: () => void };
  onDismiss: () => void;
}) {
  return (
    <div role="status" className={`flex shrink-0 items-start gap-2 border-b px-6 py-1.5 text-sm ${TONES[tone].box}`}>
      <Info className="mt-1 size-4 shrink-0" />
      <p className="min-w-0 flex-1 py-0.5">{children}</p>
      {action && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={action.label}
          title={action.label}
          className={TONES[tone].button}
          onClick={action.run}
        >
          <ArrowRight />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        className={`-mr-1.5 ${TONES[tone].button}`}
        onClick={onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}
