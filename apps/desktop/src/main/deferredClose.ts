/**
 * The `close` handler of a window that has work to do before it goes. The first press on the close button starts the work,
 * and every press until it is done is put off as well: a second one that went through would end the program in the middle
 * of it. The window closes itself afterwards, also when the work failed, so `work` needs a limit of its own.
 */
export function deferClose(window: {
  owes(): boolean;
  work(): Promise<unknown>;
  close(): void;
}): (event: { preventDefault(): void }) => void {
  let state: "open" | "working" | "done" = "open";
  return (event) => {
    if (state === "done" || (state === "open" && !window.owes())) return;
    event.preventDefault();
    if (state === "working") return;
    state = "working";
    void window
      .work()
      .catch((error: unknown) => console.error("The work before the window closes failed:", error))
      .finally(() => {
        state = "done";
        window.close();
      });
  };
}
