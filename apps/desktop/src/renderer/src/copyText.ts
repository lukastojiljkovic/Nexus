/** What the last press on a copy button did. */
export type CopyState = "idle" | "copied" | "failed";

/**
 * Puts a text on the clipboard and answers whether it got there. It never throws, so that the one who asked says beside
 * the button what happened: a press that does nothing visible reads as a copy that worked.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error("Nexus: the text could not be copied:", error);
    return false;
  }
}
