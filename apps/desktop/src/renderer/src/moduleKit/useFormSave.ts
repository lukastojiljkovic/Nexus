import { useEffect, useState } from "react";
import { createFormSave, type FormSave, type SaveState } from "./forms.js";

/**
 * A form's Save (`createFormSave`) as state. The form detaches when it
 * unmounts, so each form that can be closed is a component of its own: a write
 * that answers after it was closed then cannot close the one opened in its
 * place, and a failure does not outlive the form it belongs to.
 *
 * The button that saves is not disabled while the write is in flight, because
 * the browser takes the focus from a disabled button; a second press sends
 * nothing. Two buttons therefore take one each, unless both send the same form
 * and empty it.
 */
export function useFormSave(): SaveState & Pick<FormSave, "save"> {
  const [state, setState] = useState<SaveState>({ busy: false, failed: false });
  const [form] = useState(() => createFormSave(setState));
  useEffect(() => {
    form.attach();
    return () => form.detach();
  }, [form]);
  return { ...state, save: form.save };
}
