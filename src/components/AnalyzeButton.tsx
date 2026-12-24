import { useContext } from "react";
import { ScanSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AnalysesPaneContext } from "@/lib/analyses";

// Opens the Analyses pane from a view header; absent while the pane shows.
export default function AnalyzeButton({ label }: { label: string }) {
  const { shown, show } = useContext(AnalysesPaneContext);
  if (shown) return null;
  return (
    <Button onClick={show}>
      <ScanSearch />
      {label}
    </Button>
  );
}
