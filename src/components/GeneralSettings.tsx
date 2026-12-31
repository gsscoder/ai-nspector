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
  const suggestionsId = useId();
  const [settings, setSettings] = useState(general);
  const [error, setError] = useState<string | null>(null);

  // A save sends every field: the backend loads a missing one as its default.
  async function onChange(key: keyof General, checked: boolean) {
    const next = { ...settings, [key]: checked };
    setSettings(next);
    setError(null);
    try {
      await saveGeneralSettings(next);
    } catch (e) {
      setSettings((current) => ({ ...current, [key]: !checked }));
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
            checked={settings.aiCategoryNames}
            onCheckedChange={(checked) => void onChange("aiCategoryNames", checked)}
          />
        </SettingsRow>
      </div>
      <h4 className="text-sm font-semibold">Overview</h4>
      <div className="rounded-xl border bg-card px-5">
        <SettingsRow
          label="Use AI to suggest overview files"
          controlId={suggestionsId}
          hint={
            !helperConfigured
              ? "The Helper model is not set up. The app selects the files by name until you select a complete configuration for it in Model roles"
              : "Sends the project names and the paths and sizes of the doc files to the Helper model. When off, the app selects the files by name"
          }
        >
          <Switch
            id={suggestionsId}
            aria-describedby={`${suggestionsId}-hint`}
            checked={settings.aiDocSuggestions}
            onCheckedChange={(checked) => void onChange("aiDocSuggestions", checked)}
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
