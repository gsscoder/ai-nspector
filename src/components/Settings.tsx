import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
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

type Busy = "load" | "save" | "test" | "remove";
type Status = { kind: "ok" | "info" | "error"; text: string };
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
const EMPTY_VIEW: SettingsView = { active: null, configs: [] };
const inputClass = "field h-8";
const STATUS_COLORS: Record<Status["kind"], string> = {
  ok: "text-green-600 dark:text-green-400",
  info: "text-blue-600 dark:text-blue-400",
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

/** The saved config without its id and key state, or the defaults when none is saved. */
function formFor(config: ConfigView | undefined): ConfigInput {
  if (!config) return defaultsFor("openai");
  const { name, provider, baseUrl, model, effort } = config;
  return { name, provider, baseUrl, model, effort };
}

function Field(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">{props.label}</span>
        {props.children}
      </label>
      {props.hint && <span className="block text-xs text-muted-foreground">{props.hint}</span>}
    </div>
  );
}

export default function Settings({ onSaved }: { onSaved?: () => void }) {
  const [view, setView] = useState<SettingsView>(EMPTY_VIEW);
  const [selected, setSelected] = useState<Selection>("new");
  const [form, setForm] = useState<ConfigInput>(defaultsFor("openai"));
  const [apiKey, setApiKey] = useState("");
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [busy, setBusy] = useState<Busy | null>("load");
  const [status, setStatus] = useState<Status | null>(null);

  const azure = form.provider === "azure";
  const claude = form.provider === "anthropic";
  const keyRequired = azure || claude;
  const saved = view.configs.find((config) => config.id === selected);
  const keyStored = saved?.hasApiKey ?? false;
  // Save also makes the configuration active, so an inactive one is dirty even when it is saved.
  const dirty =
    selected !== view.active ||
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
  }

  /** Loads the saved settings and shows `selection`; without one, the active configuration, else the first. */
  async function reload(selection?: number) {
    const loaded = await getSettings();
    setView(loaded);
    const first = loaded.configs.length > 0 ? loaded.configs[0].id : "new";
    selectTab(selection ?? loaded.active ?? first, loaded);
  }

  async function persist() {
    const id = await saveConfig(selected === "new" ? null : selected, form, apiKey.trim() === "" ? undefined : apiKey);
    await reload(id);
    onSaved?.();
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

  useEffect(() => {
    void run("load", () => reload());
  }, []);

  const onSave = () =>
    run("save", async () => {
      await persist();
      return "Settings saved.";
    });

  /** Makes a saved configuration active with its stored values; unsaved edits stay in the form. */
  const onActivate = (config: ConfigView) =>
    run("save", async () => {
      await saveConfig(config.id, formFor(config));
      setView(await getSettings());
      onSaved?.();
      setStatus({ kind: "info", text: `"${config.name}" is now active.` });
    });

  const onTest = () =>
    run("test", async () => {
      if (dirty) await persist();
      return testConnection();
    });

  const onRemove = (id: number) =>
    run("remove", async () => {
      await removeConfig(id);
      await reload();
      onSaved?.();
      return "Configuration removed.";
    });

  const disabled = busy !== null;
  const keyMissing = keyRequired && !keyStored && apiKey.trim() === "";
  const incomplete =
    keyMissing || form.name.trim() === "" || form.model.trim() === "" || (!claude && form.baseUrl.trim() === "");

  return (
    <form
      className="mx-auto max-w-xl space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave();
      }}
    >
      <div>
        <h2 className="text-xl font-semibold tracking-tight">LLM settings</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Works with Claude and with any OpenAI-compatible API: OpenAI, OpenRouter, Azure, Ollama,
          LM Studio.
        </p>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">
          Click a configuration to view it. Double-click it to make it active.
        </p>
        <div role="group" aria-label="Configurations" className="flex w-fit flex-wrap gap-0.5 rounded-lg border bg-card p-0.5">
          {view.configs.map((config) => {
            const { id, name } = config;
            return (
              <Button
                key={id}
                type="button"
                size="sm"
                variant={selected === id ? "secondary" : "ghost"}
                className={selected === id ? "" : "text-muted-foreground"}
                aria-pressed={selected === id}
                title={view.active === id ? "Active configuration" : "Double-click to make active"}
                disabled={disabled}
                onClick={() => {
                  if (id !== selected) selectTab(id, view);
                }}
                onDoubleClick={() => {
                  if (view.active !== id) void onActivate(config);
                }}
              >
                {name}
                {view.active === id && (
                  <>
                    <span aria-hidden className="size-1.5 rounded-full bg-green-600 dark:bg-green-400" />
                    <span className="sr-only">(active)</span>
                  </>
                )}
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

      <Field label="Name">
        <input
          className={inputClass}
          value={form.name}
          disabled={disabled}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </Field>

      {/* Not a Field: a <label> around several buttons would forward its clicks to the first one. */}
      <div className="space-y-1.5">
        <span className="block text-sm font-medium">Provider</span>
        <div role="group" aria-label="Provider" className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5">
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
      </div>

      {!claude && (
        <Field
          label={azure ? "Resource name" : "Base URL"}
          hint={azure ? "Only the name: the app connects to https://<name>.openai.azure.com." : undefined}
        >
          <input
            className={inputClass}
            placeholder={azure ? "my-resource" : "https://api.openai.com/v1"}
            value={form.baseUrl}
            disabled={disabled}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
          />
        </Field>
      )}
      {!claude && isUnencryptedRemote(form.baseUrl) && (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          Warning: this URL uses http:// on a remote host. The API key and your code structure
          would travel unencrypted.
        </p>
      )}

      <Field label={azure ? "Deployment name" : "Model"}>
        {/* A native <datalist> shows only the options that match the typed text, so a menu lists all the models. */}
        <div className="flex gap-2">
          <input
            className={inputClass}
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
                  >
                    {id}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </Field>

      {claude && (
        <>
          <Field label="Effort" hint="Depth of reasoning. Higher is slower and costs more.">
            <select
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
          </Field>
        </>
      )}

      <Field
        label={keyRequired ? "API key (required)" : "API key"}
        hint={
          keyStored
            ? "A key is stored in the OS credential store. Leave empty to keep it."
            : keyRequired
              ? "Required. Saved in the OS credential store."
              : "Saved in the OS credential store. Leave empty for local servers without a key."
        }
      >
        <input
          className={inputClass}
          type="password"
          autoComplete="off"
          placeholder={keyStored ? "Key stored" : ""}
          value={apiKey}
          disabled={disabled}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </Field>
      {claude && (
        <p className="text-xs text-muted-foreground">
          The code structure the app sends (file tree, imports, symbols) goes to Anthropic.
        </p>
      )}

      <div className="flex items-center gap-2 pt-1">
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
              <Button type="button" variant="destructive" disabled={disabled} onClick={() => onRemove(saved.id)}>
                Confirm remove
              </Button>
              <Button type="button" variant="outline" disabled={disabled} onClick={() => setConfirmingRemove(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" disabled={disabled} onClick={() => setConfirmingRemove(true)}>
              Remove configuration
            </Button>
          ))}
      </div>

      {status && (
        <p
          role={status.kind === "error" ? "alert" : "status"}
          className={`text-sm ${STATUS_COLORS[status.kind]}`}
        >
          {status.text}
        </p>
      )}
    </form>
  );
}
