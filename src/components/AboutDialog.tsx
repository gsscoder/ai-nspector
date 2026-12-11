import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Star, X } from "lucide-react";
import appIcon from "../../src-tauri/icons/128x128.png";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

// Mirrors the opener:allow-open-url scope in src-tauri/capabilities/default.json.
const PROJECT_URL = "https://github.com/gsscoder/ai-nspector";

export default function AboutDialog({ onClose }: { onClose: () => void }) {
  // Only a label: when the read fails, the dialog shows no version.
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
  }, []);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm items-center text-center">
        <img src={appIcon} alt="" className="size-16" />
        <div>
          <DialogTitle>AI-nspector</DialogTitle>
          {version !== null && <p className="text-xs text-muted-foreground tabular-nums">Version {version}</p>}
          <DialogDescription className="mt-3">
            An AI-powered code inspector for desktop. Use it on your own repository or to explore a new one, see what is
            in it and what to improve.
          </DialogDescription>
        </div>
        <div className="flex w-full flex-col items-center gap-1 rounded-lg border p-3">
          <a
            href={PROJECT_URL}
            className="font-mono text-xs text-primary underline-offset-4 hover:underline"
            onClick={(e) => {
              e.preventDefault(); // the webview must not navigate away from the app
              openUrl(PROJECT_URL).catch((err: unknown) => console.error(err));
            }}
          >
            {PROJECT_URL}
          </a>
          <p className="flex items-center gap-1.5 text-sm">
            <Star aria-hidden className="size-4 fill-yellow-400 text-yellow-500" />
            Do you like it? Star the project on GitHub.
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="absolute top-3 right-3 text-muted-foreground"
          aria-label="Close"
          onClick={onClose}
        >
          <X />
        </Button>
      </DialogContent>
    </Dialog>
  );
}
