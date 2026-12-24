import { useId } from "react";
import SettingsRow from "@/components/SettingsRow";
import { Switch } from "@/components/ui/switch";
import { useConfirmations } from "@/lib/confirmations";
import type { ConfirmationId } from "@/settingsApi";

const QUESTIONS: { id: ConfirmationId; label: string; hint: string }[] = [
  { id: "analysisRuns", label: "Run many analyses", hint: "When a run sends more than one LLM request" },
  { id: "removeRepo", label: "Remove a repository", hint: "Closes it and stops its tasks. No files are deleted" },
  { id: "regeneratePrompt", label: "Regenerate an edited agent prompt", hint: "The new prompt replaces your edits" },
];

export default function ConfirmationSettings() {
  const idPrefix = useId();
  const { confirmations, setConfirmation } = useConfirmations();
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-base font-semibold">Confirmations</h3>
        <p className="mt-1 text-sm text-muted-foreground">Ask before the app does these actions</p>
      </div>
      <div className="divide-y rounded-xl border bg-card px-5">
        {QUESTIONS.map(({ id, label, hint }) => {
          const controlId = `${idPrefix}-${id}`;
          return (
            <SettingsRow key={id} label={label} controlId={controlId} hint={hint}>
              <Switch
                id={controlId}
                aria-describedby={`${controlId}-hint`}
                checked={confirmations[id]}
                onCheckedChange={(ask) => setConfirmation(id, ask)}
              />
            </SettingsRow>
          );
        })}
      </div>
    </section>
  );
}
