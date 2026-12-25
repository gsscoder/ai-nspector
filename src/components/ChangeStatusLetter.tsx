import { CHANGE_STATUS } from "@/lib/changes";
import { cn } from "@/lib/utils";
import type { ChangeStatus } from "@/types";

export default function ChangeStatusLetter({ status, className }: { status: ChangeStatus; className?: string }) {
  const { letter, label, className: color } = CHANGE_STATUS[status];
  return (
    <span role="img" aria-label={label} title={label} className={cn(className, "font-mono text-xs font-semibold", color)}>
      {letter}
    </span>
  );
}
