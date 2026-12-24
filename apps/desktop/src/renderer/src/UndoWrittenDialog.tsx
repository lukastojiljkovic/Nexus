import { useRef } from "react";
import { Button, Dialog } from "@nexus/ui";
import type { RestoreRecordGroup } from "../../shared/ipc.js";
import { RecordGroupList } from "./RecordGroupList.js";
import { strings } from "./strings.js";

export interface UndoWrittenDialogProps {
  /** What was added or changed since the import or the restore, by module, or null when that is not known. */
  written: readonly RestoreRecordGroup[] | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Asked before an undo that would also take away what was written after it. The
 * undo puts the whole profile back to the moment before the import, so the
 * question lists what else goes, and the opening focus is on keeping it.
 */
export function UndoWrittenDialog({ written, onConfirm, onCancel }: UndoWrittenDialogProps) {
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const s = strings.settings.restore.undoWritten;
  return (
    <Dialog
      title={s.title}
      description={written === null ? s.questionUnknown : s.question}
      onClose={onCancel}
      initialFocusRef={keepRef}
      actions={
        <>
          <Button ref={keepRef} className="nx-dialog__cancel" onClick={onCancel}>
            {s.keep}
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {s.discard}
          </Button>
        </>
      }
    >
      {written !== null && <RecordGroupList groups={written} />}
    </Dialog>
  );
}
