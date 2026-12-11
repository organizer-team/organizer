/**
 * Field-level conflict check (E2). `fieldColumns` maps each API field of a PATCH body to the
 * columns it writes; `changedSince` is `changed_fields_since(id, baseVersion)` (column names).
 * Returns the requested API fields whose columns were changed since the base version, in the
 * order of `requested`; empty means the edit can be applied (auto-merge).
 */
export function conflictingFields(
  requested: readonly string[],
  changedSince: readonly string[],
  fieldColumns: Readonly<Record<string, readonly string[]>>,
): string[] {
  const changed = new Set(changedSince);
  return requested.filter((field) =>
    (fieldColumns[field] ?? [field]).some((column) => changed.has(column)),
  );
}

/** The API fields a PATCH body sets (every key but `baseVersion` whose value is not undefined). */
export function requestedFields(body: Record<string, unknown>): string[] {
  return Object.keys(body).filter((k) => k !== 'baseVersion' && body[k] !== undefined);
}
