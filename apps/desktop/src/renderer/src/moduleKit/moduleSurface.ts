/**
 * THE shell surface a kit module's renderer half reaches for (ADR-090), in one
 * import.
 *
 * A module's page and its settings card are drawn by the same shell a
 * compiled-in module's are, so they need the same few things: the language the
 * interface is being read in (`activeLocale` — a manifest's `{ sr, en }` pair is
 * NOT rewritten in place the way a copy table is, so a module that renders one
 * has to ask), the filter's entry id (`settingsEntryId`, SET-014), the class the
 * settings page marks a matched name with (`labelClass`), and the reader for one
 * of a module's own declared pairs (`declaredText`).
 *
 * **Why a facade and not four deep paths.** Each of these otherwise arrives as a
 * `../../../renderer/src/…` path from inside a module, which says nothing about
 * why it is there; one file that says what they are is a smaller thing to keep
 * true than four call sites that each guess. Nothing here is new behaviour — it
 * is the shell's own surface, re-exported — and a kit with ONE place a module
 * reaches the shell through is what makes this the list to read when the
 * question is "what does a module actually need from the shell".
 */
export { settingsEntryId } from "../moduleSettings.js";
export { labelClass } from "../settingsSearch.js";
export { activeLocale, type Locale } from "../strings.js";
// The house's one door to `Intl` (a memoised factory per locale and options), so
// a module that writes a size, a date or a number follows the language being
// read without spelling a tag of its own.
export { numberFormat, dateTimeFormat, collator } from "../intl.js";
export { declaredText } from "./labels.js";
// The shell's `Intl` factories are the line above: `collator()` with no arguments
// is `Intl.Collator(["sr-Latn", "sr"])` for a Serbian reader, which is the
// collation rule this repository states.
export type { SettingsPanelProps } from "../moduleSettingsPanels.js";
export type { DashboardWidgetBodyProps, DashboardWidgetRenderer } from "../dashboardWidgets.js";

// --- The one way OUT of this process a module may ask for (ADR-107) ----------
//
// The renderer cannot navigate itself and cannot open a window (SEC-EL-03), so
// every external address in a kit module goes through the app's one channel,
// which is where the rule lives. `ExternalLink` is the control for the ordinary
// case; `openExternal` is for a caller that draws its own, and it answers
// whether main opened the address or refused it. A module never reaches
// `window.nexus.openExternal` itself: one door, and this is it.
export { ExternalLink, type ExternalLinkProps } from "./ExternalLink.js";
export { openExternal } from "../links.js";
// The same door for a place inside the app (ADR-106): a module that names a
// place to show asks the shell through this one event, and does not switch pages.
export { openAppLocation } from "../../../modules/assistant/renderer/location.js";

// --- What outlives a module's page -------------------------------------------
//
// Locking and closing take the page and the database with it. A module that
// records registers what it is recording, so that both wait until it is saved;
// a write that failed goes to the shell, which says so on every page and can
// send it again.
export { registerOpenRecording } from "../openEditors.js";
export { reportUnsavedExit, type UnsavedExitReport } from "../unsavedExits.js";

// --- What a module needs to DRAW a value (ADR-090) ---------------------------
//
// The app has exactly one function that turns minor units into money, and a
// module that reached past it would be a second opinion about how many para a
// dinar has. The car module is the first to reach for it (a service book prints
// prices); every module with an amount will.
export { formatMoney, formatMoneyPlain } from "../money.js";
/**
 * The house confirmation dialog (`ConfirmDialog`), for a kit module that removes
 * something the user made. It is the same component every compiled-in page's
 * destructive action goes through - without it, a module would either hand-roll a
 * second dialog (a control that drifts from the app's own) or skip the
 * confirmation on the one action that needs one.
 */
export { ConfirmDialog, type ConfirmDialogProps } from "../ConfirmDialog.js";

// --- The shell's shared components (the kit patterns, docs/design/patterns.md) ---
//
// One of each pattern, from `@nexus/ui`: a module draws its dialog, its inline
// notice, its page-level undo offer and its switchers with the same components
// the shell does, so a module cannot ship a second version of any of them.
export {
  AsyncSurface,
  Dialog,
  EmptyState,
  Notice,
  Section,
  Segmented,
  SettingsRow,
  Toast,
  Toolbar,
  useFocusTrap,
} from "@nexus/ui";

// --- A form's write ----------------------------------------------------------
//
// A form keeps what was typed until main has taken it: it closes when the write
// lands, and sends one write at a time.
export { useFormSave } from "./useFormSave.js";
