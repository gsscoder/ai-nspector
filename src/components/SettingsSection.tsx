import type { ReactNode } from "react";

/** A settings card with its title as the first row; each child is a row or a group of rows. */
export default function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card px-5 pt-4 pb-2.5">
      <h3 className="pb-1.5 text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}
