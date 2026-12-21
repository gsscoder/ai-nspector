import { Columns2, Rows2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDiffContext } from "@/lib/diffContext";

const LAYOUTS = [
  { split: false, label: "Unified", Icon: Rows2 },
  { split: true, label: "Split", Icon: Columns2 },
];

export default function DiffLayoutToggle() {
  const { split, setSplit } = useDiffContext();
  return (
    <div role="group" aria-label="Diff layout" className="flex gap-0.5">
      {LAYOUTS.map(({ split: value, label, Icon }) => (
        <Button
          key={label}
          variant={split === value ? "secondary" : "ghost"}
          size="xs"
          className={split === value ? "" : "text-muted-foreground"}
          aria-pressed={split === value}
          aria-label={label}
          title={label}
          onClick={() => setSplit(value)}
        >
          <Icon />
          <span className="hidden @4xl:inline">{label}</span>
        </Button>
      ))}
    </div>
  );
}
