import type { ReactNode } from "react";

/** One row of a settings card; the control moves below the label when both do not fit on one line. */
export default function SettingsRow({
  label,
  controlId,
  hint,
  children,
}: {
  label: string;
  /** Id of the control; the hint gets `<controlId>-hint`. Omit it for a button group: a <label> would forward its clicks to one button. */
  controlId?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2.5">
      <div className="min-w-48 flex-1 space-y-1">
        {controlId ? (
          <label htmlFor={controlId} className="block w-fit text-sm font-medium">
            {label}
          </label>
        ) : (
          <span className="block text-sm font-medium">{label}</span>
        )}
        {hint && (
          <p id={controlId && `${controlId}-hint`} className="text-xs text-muted-foreground text-pretty">
            {hint}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}
