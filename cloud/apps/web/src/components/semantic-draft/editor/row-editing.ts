/** An open row editor: which row, and its unsaved value. */
type RowEditor<T> = { index: number; value: T };

/**
 * The edit, change, apply, cancel, add and remove handlers every field table
 * in the draft editor shares. `commit` stores the rows (when given) and the
 * open editor together.
 */
export function rowEditingHandlers<T extends { name: string }, E extends RowEditor<T>>({
  rows,
  editor,
  candidate,
  valid,
  commit,
  clearError,
  newRow,
  dependentsOf,
  blocked,
}: {
  rows: readonly T[];
  editor: E | null;
  candidate: readonly T[];
  valid: boolean;
  commit: (rows: T[] | undefined, editor: E | null) => void;
  clearError: () => void;
  newRow: () => T;
  /** Fields that use the row, which must change before it can be removed. */
  dependentsOf: (name: string, index: number) => readonly string[];
  blocked: (message: string) => void;
}) {
  return {
    onEdit: (index: number) => {
      clearError();
      commit([...rows], { index, value: structuredClone(rows[index]!) } as E);
    },
    onChange: (patch: Partial<T>, extra?: Partial<E>) => {
      if (editor) commit([...rows], { ...editor, ...extra, value: { ...editor.value, ...patch } });
      clearError();
    },
    onApply: () => {
      if (valid && editor) commit([...candidate], null);
    },
    onCancel: () => commit(undefined, null),
    onAdd: () => {
      clearError();
      commit([...rows], { index: rows.length, value: newRow() } as E);
    },
    onRemove: (index: number) => {
      const name = rows[index]!.name;
      const dependents = dependentsOf(name, index);
      if (dependents.length) {
        blocked(
          `Cannot delete ${name}: used by ${dependents.join(", ")}. Update those definitions first.`,
        );
        return;
      }
      commit(
        rows.filter((_, row) => row !== index),
        null,
      );
      clearError();
    },
  };
}
