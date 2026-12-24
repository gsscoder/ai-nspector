import { useId, useState } from "react";
import SettingsRow from "@/components/SettingsRow";
import { Switch } from "@/components/ui/switch";
import { saveGeneralSettings, type General } from "@/settingsApi";

export default function GeneralSettings({
  general,
  helperConfigured,
  confirmRuns,
  onConfirmRunsChange,
}: {
  general: General;
  helperConfigured: boolean;
  confirmRuns: boolean;
  onConfirmRunsChange: (confirm: boolean) => Promise<void>; // rejects when the choice was not saved
}) {
  const id = useId();
  const confirmId = useId();
  const [aiCategoryNames, setAiCategoryNames] = useState(general.aiCategoryNames);
  const [error, setError] = useState<string | null>(null);

  async function onChange(checked: boolean) {
    const previous = aiCategoryNames;
    setAiCategoryNames(checked);
    setError(null);
    try {
      await saveGeneralSettings({ aiCategoryNames: checked });
    } catch (e) {
      setAiCategoryNames(previous);
      setError(String(e));
    }
  }

  async function changeConfirmRuns(checked: boolean) {
    setError(null);
    try {
      await onConfirmRunsChange(checked);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold">General</h3>
      <h4 className="text-sm font-semibold">Repositories</h4>
      <div className="rounded-xl border bg-card px-5">
        <SettingsRow
          label="Use AI to name new categories"
          controlId={id}
          hint={
            !helperConfigured
              ? 'The Helper model is not set up. New categories are named "Unnamed 1", "Unnamed 2" until you select a complete configuration for it in Model roles'
              : 'Sends only the repository names to the Helper model. When off, names are "Unnamed 1", "Unnamed 2"'
          }
        >
          <Switch
            id={id}
            aria-describedby={`${id}-hint`}
            checked={aiCategoryNames}
            onCheckedChange={(checked) => void onChange(checked)}
          />
        </SettingsRow>
      </div>
      <h4 className="text-sm font-semibold">Analyses</h4>
      <div className="rounded-xl border bg-card px-5">
        <SettingsRow
          label="Ask before a run sends more than one LLM request"
          controlId={confirmId}
          hint="Each analysis sends one request per module"
        >
          <Switch
            id={confirmId}
            aria-describedby={`${confirmId}-hint`}
            checked={confirmRuns}
            onCheckedChange={(checked) => void changeConfirmRuns(checked)}
          />
        </SettingsRow>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
