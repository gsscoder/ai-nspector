import { useId, useState } from "react";
import SettingsRow from "@/components/SettingsRow";
import { setModelRole, type ModelRole, type SettingsView } from "@/settingsApi";

const ROLES: { role: ModelRole; label: string; hint: string }[] = [
  { role: "core", label: "Core", hint: "Main work: overviews, modules, LLM flows and analyses." },
  {
    role: "helper",
    label: "Helper",
    hint: "Small tasks, for example names for new categories and suggestions of overview files. A lightweight model or a lower effort is usually enough.",
  },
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
    <section className="space-y-3">
      <h3 className="text-base font-semibold">Model roles</h3>
      {empty && <p className="text-sm text-muted-foreground">Add a configuration below first.</p>}
      <div className="divide-y rounded-xl border bg-card px-5">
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
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
