import type { ReactNode } from "react";

/** An empty tab where nothing is wrong. A problem gets a NoteNotice. */
export function TabPlaceholder({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-3 rounded-lg border border-dashed p-6 text-center">
      <p className="text-sm">{title}</p>
      {description && (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
      {children && <div className="flex justify-center gap-2">{children}</div>}
    </div>
  );
}
