import { useId, useState } from "react";
import SettingsRow from "@/components/SettingsRow";
import { Switch } from "@/components/ui/switch";
import { saveGeneralSettings, type General } from "@/settingsApi";

export default function GeneralSettings({
  general,
  helperConfigured,
}: {
  general: General;
  helperConfigured: boolean;
}) {
  const id = useId();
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
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
