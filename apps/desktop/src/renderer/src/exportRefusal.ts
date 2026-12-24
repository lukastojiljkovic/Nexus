import type { ArchiveRefusal } from "../../shared/ipc.js";
import { archiveModuleName } from "./moduleName.js";
import { strings } from "./strings.js";

/** What an export that wrote nothing says: what to change, and where it is. */
export function exportRefusalText({ tooLarge, module, recordName }: ArchiveRefusal): string {
  const s = strings.settings.backup;
  const name = module === null ? null : archiveModuleName(module);
  if (tooLarge) return name === null ? s.unreadableTooLarge : `${s.unreadableTooLarge} ${s.unreadableTooLargeModule} ${name}`;
  if (recordName !== null) return `${s.unreadableRecord} ${name === null ? "" : `${name}: `}${recordName}`;
  return name === null ? s.unreadable : `${s.unreadableModule} ${name}`;
}
