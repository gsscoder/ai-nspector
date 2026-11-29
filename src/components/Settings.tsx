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
  removeApiKey,
  saveSettings,
  testConnection,
  type Effort,
  type LlmSettings,
  type Provider,
} from "@/settingsApi";

type Busy = "load" | "save" | "test" | "removeKey";
type Status = { ok: boolean; text: string };

const PROVIDERS: { value: Provider; label: string }[] = [
  { value: "openai", label: "OpenAI-compatible" },
  { value: "azure", label: "Azure Foundry" },
  { value: "anthropic", label: "Claude" },
];
const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
const CLAUDE_MODELS = [DEFAULT_CLAUDE_MODEL, "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"];
const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const EMPTY_SETTINGS: LlmSettings = { provider: "openai", baseUrl: "", model: "", effort: "high" };
const inputClass = "field h-8";

/** True when the key would travel unencrypted to a machine other than this one. */
function isUnencryptedRemote(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    return url.protocol === "http:" && !LOCAL_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

function Field(props: { label: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-2">
        <label className="block flex-1 space-y-1.5">
          <span className="text-sm font-medium">{props.label}</span>
          {props.children}
        </label>
        {props.action}
      </div>
      {props.hint && <span className="block text-xs text-muted-foreground">{props.hint}</span>}
    </div>
  );
}

export default function Settings({ onSaved }: { onSaved?: () => void }) {
  const [saved, setSaved] = useState<LlmSettings>(EMPTY_SETTINGS);
  const [form, setForm] = useState<LlmSettings>(EMPTY_SETTINGS);
  const [apiKey, setApiKey] = useState("");
  const [hasApiKey, setHasApiKey] = useState(false);
  const [hasAnthropicApiKey, setHasAnthropicApiKey] = useState(false);
  const [busy, setBusy] = useState<Busy | null>("load");
  const [status, setStatus] = useState<Status | null>(null);

  const azure = form.provider === "azure";
  const claude = form.provider === "anthropic";
  const keyRequired = azure || claude;
  const keyStored = claude ? hasAnthropicApiKey : hasApiKey;
  const dirty =
    form.provider !== saved.provider ||
    form.baseUrl.trim() !== saved.baseUrl ||
    form.model.trim() !== saved.model ||
    form.effort !== saved.effort ||
    apiKey.trim() !== "";

  // The saved provider gets its saved model back. A Claude model ID is valid only for
  // Claude, and the reverse; OpenAI and Azure keep the model.
  function modelFor(provider: Provider): string {
    if (provider === saved.provider) return saved.model;
    if (provider === "anthropic" && !form.model.startsWith("claude-")) return DEFAULT_CLAUDE_MODEL;
    if (form.provider === "anthropic") return "";
    return form.model;
  }

  async function reload() {
    const { hasApiKey: llmKeyStored, hasAnthropicApiKey: anthropicKeyStored, ...values } =
      await getSettings();
    setSaved(values);
    setForm(values);
    setHasApiKey(llmKeyStored);
    setHasAnthropicApiKey(anthropicKeyStored);
    setApiKey("");
  }

  async function persist() {
    await saveSettings(form, apiKey.trim() === "" ? undefined : apiKey);
    await reload();
    onSaved?.();
  }

  async function run(kind: Busy, action: () => Promise<string | void>) {
    setBusy(kind);
    setStatus(null);
    try {
      const text = await action();
      if (text) setStatus({ ok: true, text });
    } catch (error) {
      setStatus({ ok: false, text: String(error) });
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void run("load", reload);
  }, []);

  const onSave = () =>
    run("save", async () => {
      await persist();
      return "Settings saved.";
    });

  const onTest = () =>
    run("test", async () => {
      if (dirty) await persist();
      return testConnection();
    });

  const onRemoveKey = () =>
    run("removeKey", async () => {
      await removeApiKey(form.provider);
      if (claude) setHasAnthropicApiKey(false);
      else setHasApiKey(false);
      onSaved?.();
      return "API key removed.";
    });

  const disabled = busy !== null;
  const keyMissing = keyRequired && !keyStored && apiKey.trim() === "";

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

      <div role="group" aria-label="Connection mode" className="flex w-fit gap-0.5 rounded-lg border bg-card p-0.5">
        {PROVIDERS.map(({ value, label }) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={form.provider === value ? "secondary" : "ghost"}
            className={form.provider === value ? "" : "text-muted-foreground"}
            aria-pressed={form.provider === value}
            disabled={disabled}
            onClick={() => {
              if (value === form.provider) return;
              // A typed key belongs to the provider it was typed for.
              setApiKey("");
              setForm({ ...form, provider: value, model: modelFor(value) });
            }}
          >
            {label}
          </Button>
        ))}
      </div>

      {!claude && (
        <Field
          label="Base URL"
          hint={
            azure
              ? "Resource endpoint. The full Target URI from the Azure portal also works."
              : undefined
          }
        >
          <input
            className={inputClass}
            placeholder={
              azure ? "https://<resource>.cognitiveservices.azure.com" : "https://api.openai.com/v1"
            }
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
        action={
          keyStored && (
            <Button type="button" variant="outline" disabled={disabled} onClick={onRemoveKey}>
              Remove key
            </Button>
          )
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
        <Button type="submit" disabled={disabled || !dirty || keyMissing}>
          Save
        </Button>
        <Button type="button" variant="outline" disabled={disabled} onClick={onTest}>
          {busy === "test" && (
            <span className="spinner size-3.5" />
          )}
          {busy === "test" ? "Testing…" : "Test connection"}
        </Button>
      </div>

      {status && (
        <p
          role={status.ok ? "status" : "alert"}
          className={status.ok ? "text-sm text-green-600 dark:text-green-400" : "text-sm text-destructive"}
        >
          {status.text}
        </p>
      )}
    </form>
  );
}
