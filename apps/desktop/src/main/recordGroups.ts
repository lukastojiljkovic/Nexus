import type { RestoreRecordGroup } from "../shared/ipc.js";

/** How many names one group carries to the renderer: enough to recognise what is meant, few enough to read. */
const NAMES_SHOWN = 20;

/** Records told to the user by module, with a count and the names the user gave them, in the order they came. */
export function groupRecords(
  records: Iterable<{ module: string | null; name: string | null }>,
): RestoreRecordGroup[] {
  const groups = new Map<string | null, RestoreRecordGroup>();
  for (const { module, name } of records) {
    let group = groups.get(module);
    if (group === undefined) {
      group = { module, count: 0, names: [] };
      groups.set(module, group);
    }
    group.count += 1;
    if (name !== null && group.names.length < NAMES_SHOWN) group.names.push(name);
  }
  return [...groups.values()];
}
