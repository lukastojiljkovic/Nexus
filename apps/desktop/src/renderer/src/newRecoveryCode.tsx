import { useState } from "react";
import { Dialog } from "@nexus/ui";
import { RecoveryKitCode } from "./AuthGate.js";
import { strings } from "./strings.js";

export interface NewRecoveryCode {
  /** The code to show now, or null. */
  readonly shown: string | null;
  /** Keeps a code that was just made, whatever happens to the page that asked for it. */
  hold(this: void, code: string): void;
  /** The person says that it is written down: it is forgotten here. */
  confirm(this: void): void;
}

/**
 * The recovery code that was made last, from main's answer until the person says that it is written down.
 *
 * When main answers, the code before it opens nothing any more, and no one can ask for this one again. So it waits here,
 * above the pages: the one that asked for it may show something else by then, or be gone. It outlives a lock too, and only
 * the account it opens ever shows it.
 */
export function useNewRecoveryCode(accountId: string | null): NewRecoveryCode {
  const [codes, setCodes] = useState<Readonly<Record<string, string>>>({});
  const account = accountId ?? "";
  return {
    shown: codes[account] ?? null,
    hold: (code) => setCodes((before) => ({ ...before, [account]: code })),
    confirm: () => setCodes(({ [account]: _, ...others }) => others),
  };
}

/** The code over whatever page is open. It has no way out but its own button: Escape and a press beside it do nothing. */
export function NewRecoveryCodeDialog({ code }: { code: NewRecoveryCode }) {
  const { title, description } = strings.auth.recoveryKit;
  if (code.shown === null) return null;
  return (
    <Dialog title={title} description={description} busy onClose={code.confirm}>
      <RecoveryKitCode code={code.shown} onContinue={code.confirm} />
    </Dialog>
  );
}
