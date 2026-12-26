import { useState } from "react";
import { FolderOpen } from "lucide-react";
import logo from "@/assets/logo.png";
import { Button } from "@/components/ui/button";
import { openRepo, pickFolder } from "@/api";
import type { Repo } from "@/types";

export default function StartScreen({ onOpen }: { onOpen: (repo: Repo) => void }) {
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setError(null);
    try {
      const path = await pickFolder();
      if (path) onOpen(await openRepo(path));
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="mx-auto flex h-full max-w-xl flex-col justify-center gap-8">
      <div className="relative flex flex-col items-center gap-3 text-center">
        <span
          aria-hidden
          className="size-40 bg-foreground"
          style={{ mask: `url(${logo}) center / contain no-repeat`, WebkitMask: `url(${logo}) center / contain no-repeat` }}
        />
        <h2 className="text-2xl font-semibold tracking-tight text-balance">Inspect any repository to Engineer it better</h2>
        <p className="text-sm text-pretty text-muted-foreground">
          Open a repository to see its projects and the logical modules that AI finds in them.
        </p>
        <Button size="lg" className="mt-2 px-4" onClick={open}>
          <FolderOpen />
          Open folder
        </Button>
        {error && <p className="absolute inset-x-0 top-full mt-4 text-sm break-words text-destructive">{error}</p>}
      </div>
    </div>
  );
}
