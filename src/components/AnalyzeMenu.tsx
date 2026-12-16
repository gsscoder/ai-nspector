import { ChevronDown, Clock, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import LlmHint from "@/components/LlmHint";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { isBusy, removeOperation, useOperations } from "@/lib/operations";
import type { AnalysisInfo } from "@/types";

export default function AnalyzeMenu({
  analyses,
  label,
  disabled,
  note,
  overviewMissing,
  operationKey,
  moduleId,
  onRun,
}: {
  analyses: AnalysisInfo[];
  label: string;
  disabled: boolean;
  note?: string;
  overviewMissing: boolean;
  operationKey: string;
  moduleId?: string; // of the module view; a busy task of another one is named as such
  onRun: (analysisId: string) => void;
}) {
  const llmBlocked = useLlmBlocked();
  const task = useOperations().find((t) => t.key === operationKey && isBusy(t));
  const waitingId = task?.state.kind === "waiting" ? task.id : undefined;
  const elsewhere = task !== undefined && moduleId !== undefined && task.moduleId !== moduleId;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <LlmHint />
      {waitingId !== undefined && (
        <div className="flex items-center gap-1">
          <p role="status" className="text-xs text-muted-foreground">
            {elsewhere ? "Another analysis of this project waits" : "The analysis waits"} for the repo overview.
          </p>
          <Button variant="ghost" size="sm" onClick={() => removeOperation(waitingId)}>
            Cancel
          </Button>
        </div>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button disabled={task !== undefined || llmBlocked || disabled || analyses.length === 0} />}
        >
          {!task ? <Play /> : waitingId === undefined ? <span className="spinner" /> : <Clock />}
          {!task ? label : elsewhere ? "Another analysis of this project is busy" : waitingId === undefined ? "Running" : "Waiting for overview"}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuGroup>
            {overviewMissing && (
              <DropdownMenuLabel>The analysis waits for the repo overview. Use Create overview to create it.</DropdownMenuLabel>
            )}
            {note && <DropdownMenuLabel>{note}</DropdownMenuLabel>}
            {analyses.map((a) => (
              <DropdownMenuItem key={a.id} className="flex-col items-start gap-0.5" onClick={() => onRun(a.id)}>
                <span className="font-medium">{a.name}</span>
                <span className="text-xs text-muted-foreground">{a.description}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
