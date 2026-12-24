export interface PrivateCopyWatch {
  /**
   * React's own handler of the section passes its event here. React brings it also from what the section opens elsewhere on
   * the page, such as the question before a note is deleted, which nothing in the document shows to belong to the section.
   */
  through(event: Event): void;
  stop(): void;
}

/**
 * Calls `report` for every copy or cut that puts text of the open private section on the clipboard.
 *
 * It listens on the whole page: the browser sends the event to where the selection starts, and with the whole page selected
 * that is the sidebar, although the private text is copied with it.
 */
export function watchPrivateCopies(page: Document, section: Node, report: () => void): PrivateCopyWatch {
  let sections: Event | null = null;
  const onCopy = (event: Event): void => {
    const selection = page.getSelection();
    const touches = !hasOwnSelection(event.target) && (selection?.containsNode(section, true) ?? false);
    if ((event === sections || touches) && takesSomething(event, selection)) report();
  };
  page.addEventListener("copy", onCopy);
  page.addEventListener("cut", onCopy);
  return {
    through(event) {
      sections = event;
    },
    stop() {
      page.removeEventListener("copy", onCopy);
      page.removeEventListener("cut", onCopy);
    },
  };
}

/** A text field has a selection of its own, which the page's does not show. */
function hasOwnSelection(target: EventTarget | null): target is HTMLInputElement {
  return typeof (target as Partial<HTMLInputElement> | null)?.selectionStart === "number";
}

/**
 * Whether the event put anything on the clipboard. Chromium sends it also when nothing is selected, and a cut also for text
 * that cannot be edited. The clipboard then keeps what the person had there from elsewhere, which is not the section's to clear.
 *
 * An editor that fills the clipboard by itself calls off the browser's own copying, so that is a yes.
 */
function takesSomething(event: Event, selection: Selection | null): boolean {
  if (event.defaultPrevented) return true;
  const { target } = event;
  if (event.type === "cut" && !(hasOwnSelection(target) ? !target.readOnly : (target as HTMLElement | null)?.isContentEditable)) return false;
  return hasOwnSelection(target) ? target.selectionStart !== target.selectionEnd : selection !== null && !selection.isCollapsed;
}
