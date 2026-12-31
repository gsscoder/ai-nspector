import { Autocomplete } from "@base-ui/react/autocomplete";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { matchesProvider, PROVIDER_URLS, type ProviderUrl } from "@/lib/providerUrls";

const urlOf = (entry: ProviderUrl) => entry.url;

/** A free URL textbox that suggests the base URLs of well-known providers. */
export default function BaseUrlInput({
  id,
  value,
  disabled,
  describedBy,
  onChange,
}: {
  id: string;
  value: string;
  disabled: boolean;
  describedBy: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <Autocomplete.Root
      items={PROVIDER_URLS}
      filter={matchesProvider}
      itemToStringValue={urlOf}
      openOnInputClick
      value={value}
      disabled={disabled}
      onValueChange={(next, details) => {
        // Base UI clears the value on Escape when the popup is closed; here Escape only closes the popup.
        if (details.reason === "escape-key") details.cancel();
        else onChange(next);
      }}
    >
      <Autocomplete.InputGroup className="flex w-full gap-2 @xl:w-72">
        <Autocomplete.Input
          id={id}
          aria-describedby={describedBy}
          className="field h-8 min-w-0"
          placeholder="https://api.openai.com/v1"
        />
        <Autocomplete.Trigger
          render={<Button variant="outline" size="icon" aria-label="Choose a provider URL" />}
        >
          <ChevronDown />
        </Autocomplete.Trigger>
      </Autocomplete.InputGroup>
      <Autocomplete.Portal>
        <Autocomplete.Positioner className="isolate z-50 outline-none" align="end" sideOffset={4}>
          <Autocomplete.Popup className="max-h-(--available-height) w-auto max-w-(--available-width) min-w-(--anchor-width) origin-(--transform-origin) overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-empty:hidden data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95">
            <Autocomplete.List>
              {(entry: ProviderUrl) => (
                <Autocomplete.Item
                  key={entry.url}
                  value={entry}
                  className="cursor-default rounded-md px-1.5 py-1 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <span className="block">{entry.name}</span>
                  <span className="block text-xs wrap-anywhere text-muted-foreground">{entry.url}</span>
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
