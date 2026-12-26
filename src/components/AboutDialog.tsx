import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, X } from "lucide-react";
import logo from "@/assets/logo.png";
import { Button, buttonVariants } from "@/components/ui/button";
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
      <DialogContent className="max-w-md">
        <div className="flex items-center gap-3 pr-8">
          <span
            aria-hidden
            className="size-12 shrink-0 bg-foreground"
            style={{ mask: `url(${logo}) center / contain no-repeat`, WebkitMask: `url(${logo}) center / contain no-repeat` }}
          />
          <div>
            <DialogTitle>AI-nspector</DialogTitle>
            <DialogDescription className="mt-0">Inspect any repository to Engineer it better</DialogDescription>
          </div>
        </div>
        <dl className="divide-y rounded-xl border bg-card px-4 text-sm">
          {version !== null && (
            <div className="flex min-h-11 items-center justify-between gap-6">
              <dt className="text-muted-foreground">Version</dt>
              <dd className="tabular-nums">{version}</dd>
            </div>
          )}
          <div className="flex min-h-11 items-center justify-between gap-6">
            <dt className="text-muted-foreground">License</dt>
            <dd>MIT</dd>
          </div>
          <div className="flex min-h-11 items-center justify-between gap-6">
            <dt className="text-muted-foreground">Source code</dt>
            <dd>
              <a
                href={PROJECT_URL}
                className={buttonVariants({ variant: "outline", size: "sm" })}
                onClick={(e) => {
                  e.preventDefault(); // the webview must not navigate away from the app
                  openUrl(PROJECT_URL).catch((err: unknown) => console.error(err));
                }}
              >
                GitHub
                <ExternalLink aria-hidden />
              </a>
            </dd>
          </div>
        </dl>
        <p className="text-center text-xs text-muted-foreground">© 2026 koder0x</p>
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
