import { createPortal } from "react-dom";
import { Button } from "../../button";
import { DialogClose } from "../../dialog";
import { ErrorNotice } from "../../error-notice";

/**
 * A tile editor's Cancel and Save: at the foot of its form, or in a place its host
 * gives them, e.g. a page's header. There, they save the form by its id.
 */
export function EditorActions({
  slot,
  formId,
  onCancel,
  saveLabel,
  blocked,
  disabled,
  saving,
  error,
}: {
  /** Where the host wants them; null until that is on the page, absent for the form's foot. */
  readonly slot?: HTMLElement | null | undefined;
  readonly formId?: string | undefined;
  /** Absent in a dialog, which Cancel closes. */
  readonly onCancel?: (() => void) | undefined;
  readonly saveLabel: string;
  /** Why it can't save yet. */
  readonly blocked?: string | undefined;
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly error: string | null;
}) {
  const notice = error ? <ErrorNotice message={error} className="mr-auto self-center" /> : null;
  const cancel = (
    <Button type="button" size="sm" variant="ghost" {...(onCancel ? { onClick: onCancel } : {})}>
      Cancel
    </Button>
  );
  const buttons = (
    <>
      {onCancel ? cancel : <DialogClose asChild>{cancel}</DialogClose>}
      <Button
        type="submit"
        size="sm"
        {...(formId ? { form: formId } : {})}
        disabled={disabled}
        title={blocked}
        loading={saving}
      >
        {saveLabel}
      </Button>
    </>
  );
  if (slot === undefined)
    return (
      <div className="flex justify-end gap-2">
        {notice}
        {buttons}
      </div>
    );
  return (
    <>
      {notice}
      {slot ? createPortal(buttons, slot) : null}
    </>
  );
}
