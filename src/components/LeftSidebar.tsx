import type { ReactNode } from "react";
import { Braces, Folders } from "lucide-react";

// The icon rail at the left window edge stays visible; the panel next to it can be collapsed.
export default function LeftSidebar({
  open,
  onToggle,
  titleControls,
  footer,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  titleControls: ReactNode; // right of the app mark, only while open
  footer: ReactNode; // actions at the bottom of the rail
  children: ReactNode; // the panel; stays mounted while collapsed to keep its state
}) {
  return (
    <aside className="flex shrink-0 flex-col bg-card/40">
      {/* The transparent borders center the mark over the rail and align the strip with the title bar. */}
      <div data-tauri-drag-region className="flex h-9 shrink-0 select-none items-center border-b border-transparent">
        <h1
          data-tauri-drag-region
          aria-label="ai-nspector"
          className="flex w-12 items-center justify-center self-stretch border-r border-transparent"
        >
          <Braces aria-hidden strokeWidth={2.75} className="pointer-events-none size-4" />
        </h1>
        {open && (
          <div data-tauri-drag-region className="flex flex-1 items-center pr-2">
            {titleControls}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-12 shrink-0 flex-col items-center border-r pt-1 pb-2">
          <button
            className="flex size-8 items-center justify-center rounded-md bg-foreground/10 outline-none focus-visible:ring-1 focus-visible:ring-ring"
            aria-label="Repositories"
            aria-expanded={open}
            title="Repositories"
            data-focus-id="rail:repositories"
            onClick={onToggle}
          >
            <Folders className="size-4" />
          </button>
          <div className="mt-auto flex flex-col items-center gap-1">{footer}</div>
        </div>
        <div className={open ? "flex min-h-0" : "hidden"}>{children}</div>
      </div>
    </aside>
  );
}
