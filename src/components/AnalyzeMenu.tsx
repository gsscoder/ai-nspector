import { ChevronDown, Play } from "lucide-react";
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
import type { AnalysisInfo } from "@/types";

export default function AnalyzeMenu({
  analyses,
  fileCount,
  overviewMissing,
  running,
  onRun,
}: {
  analyses: AnalysisInfo[];
  fileCount: number;
  overviewMissing: boolean;
  running: boolean;
  onRun: (analysisId: string) => void;
}) {
  const llmBlocked = useLlmBlocked();

  return (
    <div className="flex items-center gap-2">
      <LlmHint />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button disabled={running || llmBlocked || fileCount === 0 || analyses.length === 0} />}
        >
          {running ? <span className="spinner" /> : <Play />}
          {running ? "Running" : `Analyze ${fileCount} ${fileCount === 1 ? "file" : "files"}`}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuGroup>
            {overviewMissing && (
              <DropdownMenuLabel>Generate the repo overview first. The analysis needs it.</DropdownMenuLabel>
            )}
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
