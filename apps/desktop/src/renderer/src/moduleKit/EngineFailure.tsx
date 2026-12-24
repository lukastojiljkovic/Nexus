import { useEffect, useState } from "react";

import type { LocalEngine } from "../../../shared/ipc.js";
import { strings } from "../strings.js";
import { ExternalLink } from "./ExternalLink.js";

/**
 * Microsoft's own page of the current redistributables. The address opens in the
 * user's browser, on their click; the app downloads nothing from it.
 */
export const VISUAL_CPP_PAGE = "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist";

/** Asks main whether the engine failed because the Visual C++ runtime is missing or too old. No answer counts as no. */
export async function askEngineRuntimeMissing(engine: LocalEngine): Promise<boolean> {
  try {
    return await window.nexus.engineRuntimeMissing(engine);
  } catch (error) {
    console.error("Nexus: the engine's runtime could not be checked:", error);
    return false;
  }
}

/** What a failure reads as: the missing package and where to get it, or the caller's own message. */
export function EngineFailureText({
  missing,
  message,
}: {
  /** `null` while main has not answered. */
  readonly missing: boolean | null;
  readonly message: string;
}) {
  if (missing === null) return null;
  if (!missing) return <span>{message}</span>;
  return (
    <>
      <span>{strings.engines.runtimeMissing}</span>{" "}
      <ExternalLink href={VISUAL_CPP_PAGE}>{strings.engines.runtimePage}</ExternalLink>
    </>
  );
}

/**
 * The text of a local engine's failure, for the place that asked the engine.
 *
 * Mount it when the engine has failed: it asks main once, and then draws either the
 * missing Visual C++ runtime with a button to Microsoft's page, or `message`. The
 * caller draws the line around it, with its own class and role.
 */
export function EngineFailure({ engine, message }: { readonly engine: LocalEngine; readonly message: string }) {
  const [missing, setMissing] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void askEngineRuntimeMissing(engine).then((answer) => {
      if (live) setMissing(answer);
    });
    return () => {
      live = false;
    };
  }, [engine]);
  return <EngineFailureText missing={missing} message={message} />;
}
