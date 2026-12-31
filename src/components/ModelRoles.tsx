import { useId, useState } from "react";
import SettingsRow from "@/components/SettingsRow";
import { setModelRole, type ModelRole, type SettingsView } from "@/settingsApi";

const ROLES: { role: ModelRole; label: string; hint: string }[] = [
  {
    role: "helper",
    label: "Helper",
    hint: "A light model is enough for small tasks, such as category names and overview file suggestions",
  },
  { role: "core", label: "Core", hint: "Main work: overviews, modules, LLM flows and analyses" },
];

export default function ModelRoles({ view, onChanged }: { view: SettingsView; onChanged: () => void }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = view.configs.length === 0;

  async function onChange(role: ModelRole, value: string) {
    const config = view.configs.find((c) => String(c.id) === value);
    if (!config) return;
    setBusy(true);
    setError(null);
    try {
      await setModelRole(role, config.id);
      onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {empty && <p className="py-2.5 text-xs text-muted-foreground text-pretty">Add a configuration below first</p>}
      {ROLES.map(({ role, label, hint }) => {
        const controlId = `${id}-${role}`;
        const current = view.roles[role];
        return (
          <SettingsRow key={role} label={label} controlId={controlId} hint={hint}>
            <select
              id={controlId}
              aria-describedby={`${controlId}-hint`}
              className="field h-8 @xl:w-72"
              value={current === null ? "" : String(current)}
              disabled={empty || busy}
              onChange={(e) => void onChange(role, e.target.value)}
            >
              {current === null && (
                <option value="" disabled>
                  Choose a configuration
                </option>
              )}
              {view.configs.map((config) => (
                <option key={config.id} value={String(config.id)}>
                  {config.name} · {config.model}
                </option>
              ))}
            </select>
          </SettingsRow>
        );
      })}
      {error && (
        <p role="alert" className="py-2.5 text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      )}
    </>
  );
}
