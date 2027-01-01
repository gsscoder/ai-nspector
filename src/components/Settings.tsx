import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import BaseUrlInput from "@/components/BaseUrlInput";
import ConfirmationSettings from "@/components/ConfirmationSettings";
import GeneralSettings from "@/components/GeneralSettings";
import ModelRoles from "@/components/ModelRoles";
import SettingsRow from "@/components/SettingsRow";
import SettingsSection from "@/components/SettingsSection";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isComplete } from "@/lib/llmConfigured";
import {
  cloneConfig,
  getSettings,
  removeConfig,
  saveConfig,
  testConnection,
  type ConfigInput,
  type ConfigView,
  type Effort,
  type Provider,
  type SettingsView,
} from "@/settingsApi";
import { movesOrigin } from "@/lib/providerUrls";

type Busy = "save" | "test" | "clone" | "remove";
type Status = { kind: "ok" | "error"; text: string };
/** A saved configuration id, or the tab that creates a configuration. */
type Selection = number | "new";

const PROVIDERS: { value: Provider; label: string }[] = [
  { value: "openai", label: "OpenAI-compatible" },
  { value: "azure", label: "Azure Foundry" },
  { value: "anthropic", label: "Claude" },
];
const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
const CLAUDE_MODELS = [DEFAULT_CLAUDE_MODEL, "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"];
const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const inputClass = "field h-8 @xl:w-72";
const STATUS_COLORS: Record<Status["kind"], string> = {
  ok: "text-green-700 dark:text-green-400",
  error: "text-destructive",
};

/** True when the key would travel unencrypted to a machine other than this one. */
function isUnencryptedRemote(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    return url.protocol === "http:" && !LOCAL_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

function defaultsFor(provider: Provider): ConfigInput {
  const model = provider === "anthropic" ? DEFAULT_CLAUDE_MODEL : "";
  return { name: "", provider, baseUrl: "", model, effort: "high" };
}

/** The Core configuration, else the first one, else the tab that creates one. */
function initialSelection(view: SettingsView): Selection {
  return view.roles.core ?? view.configs[0]?.id ?? "new";
}

/** The saved config without its id and key state, or the defaults when none is saved. */
function formFor(config: ConfigView | undefined): ConfigInput {
  if (!config) return defaultsFor("openai");
  const { name, provider, baseUrl, model, effort } = config;
  return { name, provider, baseUrl, model, effort };
}

export default function Settings({ onSaved }: { onSaved: () => void }) {
  const [view, setView] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const loaded = await getSettings();
    setView(loaded);
    return loaded;
  }

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
  }, []);

  return (
    <div className="@container mx-auto max-w-2xl space-y-6 pb-6">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {view && (
        <>
          <GeneralSettings
            general={view.general}
            helperConfigured={isComplete(view.configs.find((c) => c.id === view.roles.helper))}
          />
          <ConfirmationSettings />
          <LlmConfigurations
            view={view}
            onReload={reload}
            onSaved={onSaved}
            onRolesChanged={() => {
              reload().then(onSaved, (e) => setError(String(e)));
            }}
          />
        </>
      )}
    </div>
  );
}

function LlmConfigurations({
  view,
  onReload,
  onSaved,
  onRolesChanged,
}: {
  view: SettingsView;
  onReload: () => Promise<SettingsView>;
  onSaved: () => void;
  onRolesChanged: () => void;
}) {
  const formId = useId();
  const [selected, setSelected] = useState<Selection>(() => initialSelection(view));
  const [form, setForm] = useState<ConfigInput>(() => formFor(view.configs.find((config) => config.id === selected)));
  const [apiKey, setApiKey] = useState("");
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [status, setStatus] = useState<Status | null>(null);

  const azure = form.provider === "azure";
  const claude = form.provider === "anthropic";
  const keyRequired = azure || claude;
  const saved = view.configs.find((config) => config.id === selected);
  const keyDropped = saved !== undefined && saved.hasApiKey && !claude && movesOrigin(saved.baseUrl, form.baseUrl.trim());
  const keyStored = (saved?.hasApiKey ?? false) && !keyDropped;
  const dirty =
    !saved ||
    form.name.trim() !== saved.name ||
    form.baseUrl.trim() !== saved.baseUrl ||
    form.model.trim() !== saved.model ||
    form.effort !== saved.effort ||
    apiKey.trim() !== "";

  function selectTab(selection: Selection, from: SettingsView) {
    setSelected(selection);
    setForm(formFor(from.configs.find((config) => config.id === selection)));
    // A typed key belongs to the configuration it was typed for.
    setApiKey("");
    setConfirmingRemove(false);
    setStatus(null);
  }

  /** Loads the saved settings and shows `selection`; without one, the Core configuration, else the first. */
  async function reload(selection?: number) {
    const loaded = await onReload();
    selectTab(selection ?? initialSelection(loaded), loaded);
  }

  async function persist() {
    const id = await saveConfig(selected === "new" ? null : selected, form, apiKey.trim() === "" ? undefined : apiKey);
    await reload(id);
    onSaved();
    return id;
  }

  async function run(kind: Busy, action: () => Promise<string | void>) {
    setBusy(kind);
    setStatus(null);
    try {
      const text = await action();
      if (text) setStatus({ kind: "ok", text });
    } catch (error) {
      setStatus({ kind: "error", text: String(error) });
    } finally {
      setBusy(null);
    }
  }

  const onSave = () =>
    run("save", async () => {
      await persist();
      return "Configuration saved";
    });

  const onTest = () =>
    run("test", async () => {
      const id = saved && !dirty ? saved.id : await persist();
      return testConnection(id);
    });

  const onClone = (id: number) =>
    run("clone", async () => {
      await reload(await cloneConfig(id));
      return "Configuration cloned";
    });

  const onRemove = (id: number) =>
    run("remove", async () => {
      await removeConfig(id);
      await reload();
      onSaved();
      return "Configuration removed";
    });

  const disabled = busy !== null;
  const usedByRole = saved !== undefined && (saved.id === view.roles.core || saved.id === view.roles.helper);
  // The last configuration can go: the roles then have nothing to point to.
  const removeBlocked = usedByRole && view.configs.length > 1;
  const unencrypted = !claude && isUnencryptedRemote(form.baseUrl);
  const keyMissing = keyRequired && !keyStored && apiKey.trim() === "";
  const incomplete =
    keyMissing || form.name.trim() === "" || form.model.trim() === "" || (!claude && form.baseUrl.trim() === "");

  return (
    <SettingsSection title="LLM setup">
      <ModelRoles view={view} onChanged={onRolesChanged} />

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void onSave();
        }}
      >
        {/* The only line in the card: the roles above save at once, the form below needs Save. */}
        <div className="mt-2.5 border-t pt-2.5">
          <div className="space-y-3 py-2.5">
            <h4 className="text-sm font-semibold">Configurations</h4>
            <div role="group" aria-label="Configurations" className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg border bg-card p-0.5">
              {view.configs.map((config) => {
                const { id, name } = config;
                return (
                  <Button
                    key={id}
                    type="button"
                    size="sm"
                    variant={selected === id ? "secondary" : "ghost"}
                    className={`max-w-full ${selected === id ? "" : "text-muted-foreground"}`}
                    aria-pressed={selected === id}
                    disabled={disabled}
                    onClick={() => {
                      if (id !== selected) selectTab(id, view);
                    }}
                  >
                    <span className="truncate">{name}</span>
                  </Button>
                );
              })}
              <Button
                type="button"
                size="sm"
                variant={selected === "new" ? "secondary" : "ghost"}
                className={selected === "new" ? "" : "text-muted-foreground"}
                aria-pressed={selected === "new"}
                disabled={disabled}
                onClick={() => {
                  if (selected !== "new") selectTab("new", view);
                }}
              >
                + New
              </Button>
            </div>
          </div>

          <SettingsRow label="Name" controlId={`${formId}-name`}>
            <input
              id={`${formId}-name`}
              className={inputClass}
              value={form.name}
              disabled={disabled}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </SettingsRow>

          <SettingsRow label="Provider">
            <div role="group" aria-label="Provider" className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg border bg-card p-0.5">
              {PROVIDERS.map(({ value, label }) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={form.provider === value ? "secondary" : "ghost"}
                  className={form.provider === value ? "" : "text-muted-foreground"}
                  aria-pressed={form.provider === value}
                  // The provider of a saved configuration cannot change.
                  disabled={disabled || selected !== "new"}
                  onClick={() => {
                    if (value !== form.provider) {
                      setForm({ ...defaultsFor(value), name: form.name });
                      setApiKey("");
                    }
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </SettingsRow>

          {!claude && (
            <SettingsRow
              label={azure ? "Resource name" : "Base URL"}
              controlId={`${formId}-url`}
              hint={azure ? "Only the name: the app connects to https://<name>.openai.azure.com" : undefined}
            >
              {azure ? (
                <input
                  id={`${formId}-url`}
                  aria-describedby={`${formId}-url-hint`}
                  className={inputClass}
                  placeholder="my-resource"
                  value={form.baseUrl}
                  disabled={disabled}
                  onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                />
              ) : (
                <BaseUrlInput
                  id={`${formId}-url`}
                  describedBy={unencrypted ? `${formId}-url-warning` : undefined}
                  value={form.baseUrl}
                  disabled={disabled}
                  onChange={(baseUrl) => setForm({ ...form, baseUrl })}
                />
              )}
              {unencrypted && (
                <p id={`${formId}-url-warning`} className="basis-full text-xs text-amber-700 dark:text-amber-300">
                  Warning: this remote http:// URL sends the API key and your code structure unencrypted
                </p>
              )}
            </SettingsRow>
          )}

          <SettingsRow label={azure ? "Deployment name" : "Model"} controlId={`${formId}-model`}>
            {/* A native <datalist> shows only the options that match the typed text, so a menu lists all the models. */}
            <div className="flex w-full gap-2 @xl:w-72">
              <input
                id={`${formId}-model`}
                className="field h-8 min-w-0"
                placeholder={claude ? DEFAULT_CLAUDE_MODEL : "gpt-4o-mini"}
                value={form.model}
                disabled={disabled}
                onChange={(e) => setForm({ ...form, model: e.target.value })}
              />
              {claude && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button variant="outline" size="icon" aria-label="Choose a Claude model" disabled={disabled} />}
                  >
                    <ChevronDown />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto min-w-48">
                    {CLAUDE_MODELS.map((id) => (
                      <DropdownMenuCheckboxItem
                        key={id}
                        checked={id === form.model}
                        onCheckedChange={() => setForm({ ...form, model: id })}
                        closeOnClick
                      >
                        {id}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </SettingsRow>

          {claude && (
            <SettingsRow
              label="Effort"
              controlId={`${formId}-effort`}
              hint="Higher reasoning depth is slower and costs more"
            >
              <select
                id={`${formId}-effort`}
                aria-describedby={`${formId}-effort-hint`}
                className={inputClass}
                value={form.effort}
                disabled={disabled}
                onChange={(e) => {
                  const effort = EFFORTS.find((value) => value === e.target.value);
                  if (effort) setForm({ ...form, effort });
                }}
              >
                {EFFORTS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </SettingsRow>
          )}

          <SettingsRow
            label={keyRequired ? "API key (required)" : "API key"}
            controlId={`${formId}-key`}
            hint={
              keyStored
                ? "Leave empty to keep the key in the OS credential store"
                : keyDropped
                  ? "The new address deletes the stored key. Enter the key for this address"
                  : keyRequired
                    ? "Required and saved in the OS credential store"
                    : "Saved in the OS credential store, or empty for local servers without a key"
            }
          >
            <input
              id={`${formId}-key`}
              aria-describedby={`${formId}-key-hint`}
              className={inputClass}
              type="password"
              autoComplete="off"
              placeholder={keyStored ? "Key stored" : ""}
              value={apiKey}
              disabled={disabled}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {claude && (
              <p className="basis-full text-xs text-muted-foreground">
                The code structure the app sends (file tree, imports, symbols) goes to Anthropic
              </p>
            )}
          </SettingsRow>

          <div className="space-y-3 pt-4 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={disabled || !dirty || incomplete}>
                Save
              </Button>
              <Button type="button" variant="outline" disabled={disabled || incomplete} onClick={onTest}>
                {busy === "test" && (
                  <span className="spinner size-3.5" />
                )}
                {busy === "test" ? "Testing…" : "Test connection"}
              </Button>
              {saved &&
                (confirmingRemove ? (
                  <>
                    <Button type="button" variant="destructive" className="@xl:ml-auto" disabled={disabled || removeBlocked} onClick={() => onRemove(saved.id)}>
                      Confirm remove
                    </Button>
                    <Button type="button" variant="outline" disabled={disabled} onClick={() => setConfirmingRemove(false)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      // A disabled button ignores the pointer, which would hide the title.
                      className="disabled:pointer-events-auto @xl:ml-auto"
                      title={dirty ? "Save the changes before you clone" : undefined}
                      disabled={disabled || dirty}
                      onClick={() => onClone(saved.id)}
                    >
                      Clone
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={disabled || removeBlocked}
                      onClick={() => setConfirmingRemove(true)}
                    >
                      Remove configuration
                    </Button>
                  </>
                ))}
            </div>
            {status && (
              <p
                role={status.kind === "error" ? "alert" : "status"}
                className={`text-sm wrap-anywhere ${STATUS_COLORS[status.kind]}`}
              >
                {status.text}
              </p>
            )}
          </div>
        </div>
      </form>
    </SettingsSection>
  );
}
