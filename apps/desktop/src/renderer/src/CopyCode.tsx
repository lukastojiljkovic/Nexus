import { Button } from "@nexus/ui";
import { useState } from "react";
import { copyText, type CopyState } from "./copyText.js";
import { strings } from "./strings.js";

/**
 * "Copy" under a recovery code. A code is shown once, so a copy that failed has to say so here and name the ways that
 * are left: whoever believes that it is on the clipboard goes on and loses the only way back into the account.
 */
export function CopyCodeButton({ state, onPress }: { state: CopyState; onPress: () => void }) {
  const s = strings.auth.recoveryKit;
  return (
    <>
      <Button size="sm" onClick={onPress}>
        {state === "copied" ? s.copied : s.copy}
      </Button>
      {state === "failed" && (
        <p className="auth__error" role="alert">
          {s.copyFailed}
        </p>
      )}
    </>
  );
}

export function CopyCode({ code }: { code: string }) {
  const [state, setState] = useState<CopyState>("idle");
  return (
    <CopyCodeButton
      state={state}
      onPress={() => void copyText(code).then((copied) => setState(copied ? "copied" : "failed"))}
    />
  );
}
