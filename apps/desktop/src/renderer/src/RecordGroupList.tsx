import type { RestoreRecordGroup } from "../../shared/ipc.js";
import { archiveModuleName } from "./moduleName.js";
import { strings } from "./strings.js";

/** Records by module: the module, how many, and the names the user gave them. */
export function RecordGroupList({ groups }: { groups: readonly RestoreRecordGroup[] }) {
  return (
    <ul className="set__restore-problems">
      {groups.map(({ module, count, names }) => (
        <li key={module ?? ""} className="nx-hint">
          {module === null ? strings.settings.restore.settledPrivate : archiveModuleName(module)} ({count})
          {names.length > 0 && <>: {names.join("; ")}{count > names.length && "; …"}</>}
        </li>
      ))}
    </ul>
  );
}
