import { useId } from "react";
import SettingsRow from "@/components/SettingsRow";
import SettingsSection from "@/components/SettingsSection";
import { Switch } from "@/components/ui/switch";
import { useConfirmations } from "@/lib/confirmations";
import type { ConfirmationId } from "@/settingsApi";

const QUESTIONS: { id: ConfirmationId; label: string; hint: string }[] = [
  { id: "analysisRuns", label: "Run many analyses", hint: "When a run sends more than one LLM request" },
  { id: "removeRepo", label: "Remove a repository", hint: "Closes it and stops its tasks, but deletes no files" },
  { id: "regeneratePrompt", label: "Regenerate an edited agent prompt", hint: "The new prompt replaces your edits" },
];

export default function ConfirmationSettings() {
  const idPrefix = useId();
  const { confirmations, setConfirmation } = useConfirmations();
  return (
    <SettingsSection title="Confirmations">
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
    </SettingsSection>
  );
}
