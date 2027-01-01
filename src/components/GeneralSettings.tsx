import { useId, useState } from "react";
import SettingsRow from "@/components/SettingsRow";
import SettingsSection from "@/components/SettingsSection";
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
  // A second save would send the value that the first one has not stored yet.
  const [saving, setSaving] = useState(false);

  // A save sends every field: the backend loads a missing one as its default.
  async function onChange(key: keyof General, checked: boolean) {
    const next = { ...settings, [key]: checked };
    setSettings(next);
    setError(null);
    setSaving(true);
    try {
      await saveGeneralSettings(next);
    } catch (e) {
      setSettings((current) => ({ ...current, [key]: !checked }));
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title="General">
      <h4 className="pt-2.5 text-sm font-semibold">AI assistance</h4>
      <SettingsRow
        label="Use AI to name new categories"
        controlId={id}
        hint={
          !helperConfigured
            ? 'New categories are named "Unnamed 1", "Unnamed 2" until you set up the Helper model in LLM setup'
            : 'Sends only the repository names to the Helper model, or names them "Unnamed 1", "Unnamed 2" when off'
        }
      >
        <Switch
          id={id}
          disabled={saving}
          aria-describedby={`${id}-hint`}
          checked={settings.aiCategoryNames}
          onCheckedChange={(checked) => void onChange("aiCategoryNames", checked)}
        />
      </SettingsRow>
      <SettingsRow
        label="Use AI to suggest overview files"
        controlId={suggestionsId}
        hint={
          !helperConfigured
            ? "The app selects the files by name until you set up the Helper model in LLM setup"
            : "Sends project names and doc file paths and sizes to the Helper model, or selects files by name when off"
        }
      >
        <Switch
          id={suggestionsId}
          disabled={saving}
          aria-describedby={`${suggestionsId}-hint`}
          checked={settings.aiDocSuggestions}
          onCheckedChange={(checked) => void onChange("aiDocSuggestions", checked)}
        />
      </SettingsRow>
      {error && (
        <p role="alert" className="py-2.5 text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      )}
    </SettingsSection>
  );
}
