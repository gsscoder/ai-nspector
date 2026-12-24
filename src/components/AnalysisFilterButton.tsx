import { useContext } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AnalysisCatalogContext } from "@/lib/analyses";

// Names the analysis that limits a view and clears it on a click. The button unmounts then, so the caller moves the focus.
export default function AnalysisFilterButton({ analysisId, onClear }: { analysisId: string; onClear: () => void }) {
  const { analyses } = useContext(AnalysisCatalogContext);
  const name = analyses.find((a) => a.id === analysisId)?.name ?? analysisId;
  return (
    <Button
      variant="secondary"
      size="sm"
      className="mr-auto max-w-full"
      aria-label={`Clear filter: ${name}`}
      title="Clear the filter"
      onClick={onClear}
    >
      <span className="truncate">Filter: {name}</span>
      <X />
    </Button>
  );
}
