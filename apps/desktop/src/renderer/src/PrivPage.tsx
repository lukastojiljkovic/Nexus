import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ClipboardEvent, Dispatch, FormEvent, SetStateAction } from "react";
import * as Y from "yjs";
import {
  AsyncSurface,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Icon,
  Notice,
  PageHeader,
  TextField,
  Toast,
  type AsyncState,
} from "@nexus/ui";
import {
  PRIV_CLIPBOARD_CLEAR_MS,
  type PrivCodeLossAnswer,
  type PrivNoteListEntry,
  type PrivStatus,
} from "../../shared/ipc.js";
import { authErrorMessage, formatCountdown, passcodeMeetsPolicy } from "./AuthGate.js";
import { type PrivateCopyWatch, watchPrivateCopies } from "./privClipboard.js";
import { answerTo, askedAfter, asksForCode, NOT_ASKED, PresentCodeField } from "./privCodeLoss.js";
import { codeFormProblem, lockFace, reopenErrorMessage } from "./privReopenForm.js";
import { dateTimeFormat } from "./intl.js";
import { NotePopover } from "./notePopover.js";
import { flushOpenEditors } from "./openEditors.js";
import { PrivNoteEditor } from "./PrivNoteEditor.js";
import { TypedConfirmDialog } from "./TypedConfirmDialog.js";
import { strings } from "./strings.js";
import { moduleName } from "./moduleName.js";
import { ModuleSettingsGear } from "./moduleSettingsGear.js";
import { PRIV_LOCKED_EVENT, crossPrivateLine } from "./privEvents.js";

/**
 * The „Privatno" section page (PRIV v1 / ADR-057 §5): one component, three
 * faces decided by `priv:status` — the honest SETUP screen (first open), the
 * LOCK screen (set up, locked), and the section itself (list + private
 * editor). The DEK never reaches this renderer; every face only ever holds
 * what main answered.
 *
 * The section can lock UNDERNEATH this page — main's idle timer, minimize,
 * an app lock, the panic shortcut — so the page re-reads status on window
 * focus, on the `nexus-priv-locked` event `App` fires after the shortcut,
 * and after any failed data call (`onMaybeLocked`). A stale unlocked face
 * never shows content: main refuses every data call while locked, so the
 * worst a race can produce is an error line and an immediate flip to the
 * lock screen.
 */

/** Note-list date, `NotesPage`'s own compact recipe, in the active locale. */
function formatNoteDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : dateTimeFormat({ day: "2-digit", month: "short" }).format(date);
}

/** A list entry's display title — the untitled fallback is also what a typed confirm matches against. */
function displayTitle(entry: PrivNoteListEntry): string {
  const title = entry.title?.trim() ?? "";
  return title.length > 0 ? title : strings.notes.untitled;
}

/**
 * A setup choice row's class, with the chosen one marked.
 *
 * The radio dot alone was carrying the whole answer: two stacked options in the
 * same grey, on the screen that decides how the most sensitive data in the app
 * is locked. The chosen one now reads typographically — accent name plus weight,
 * the app's one way of saying „this one" — and the row keeps a quiet surface
 * tint under the pointer. No fill, no border, no glow.
 */
function choiceRowClass(chosen: boolean): string {
  return chosen ? "priv__choice-row priv__choice-row--on" : "priv__choice-row";
}

/**
 * The mark both PRIV gates lead with — the section's own, not the app's ✦.
 *
 * The lock screen is the screen a person meets when this section is sealed, and
 * the one thing it must say before its title is WHICH door this is. „Nexus" is
 * something they already know; that this is the private section is the fact
 * that makes the field below it make sense.
 */
function PrivGateMark() {
  return (
    <span className="priv__gate-mark" aria-hidden="true">
      <Icon name="priv" size={32} />
    </span>
  );
}

export interface PrivPageProps {
  profileId: string;
  /** Takes the recovery code that the set-up made: this page is not the place for it, its status can change at any moment. */
  onNewRecoveryCode: (code: string) => void;
}

export function PrivPage({ profileId, onNewRecoveryCode }: PrivPageProps) {
  const [status, setStatus] = useState<PrivStatus | null>(null);
  const [failed, setFailed] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await window.nexus.privStatus(profileId));
      setFailed(false);
    } catch (error) {
      setFailed(true);
      console.error("Nexus: failed to read the private section's status:", error);
    }
  }, [profileId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // The three out-of-band lock paths (see the module header). Focus is the
  // broad net: main may have auto-locked while the user was away, and the
  // first interaction back must meet the lock screen, not a dead section.
  useEffect(() => {
    const recheck = () => void loadStatus();
    window.addEventListener("focus", recheck);
    window.addEventListener(PRIV_LOCKED_EVENT, recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      window.removeEventListener(PRIV_LOCKED_EVENT, recheck);
    };
  }, [loadStatus]);

  if (failed || status === null) {
    // The skeleton needs a width of its own here: `.priv--center` centres its
    // one child, so a stretch-width skeleton would size to its own (zero)
    // content and draw nothing at all. `.priv__loading` gives it the gate
    // card's width, which is also the shape this load resolves into. The
    // failure takes the same frame. Its title is `moduleName`, not a
    // hand-written fallback: the section's name is the sidebar's.
    return (
      <div className="priv priv--center">
        <AsyncSurface
          className="priv__loading"
          state={failed ? { status: "failed" } : { status: "loading" }}
          loadingLabel={strings.app.loading}
          failureTitle={moduleName("priv")}
          failureMessage={strings.priv.section.loadError}
          retry={{ label: strings.priv.section.retry, onClick: () => void loadStatus() }}
          loadingRows={3}
        >
          {() => null}
        </AsyncSurface>
      </div>
    );
  }
  if (!status.setUp) {
    return <PrivSetup profileId={profileId} onStatusChange={setStatus} onNewRecoveryCode={onNewRecoveryCode} />;
  }
  if (!status.unlocked) {
    return <PrivLockScreen profileId={profileId} status={status} onStatusChange={setStatus} />;
  }
  return <PrivSection profileId={profileId} onStatusChange={setStatus} onRecheck={loadStatus} />;
}

// --- Setup (first open) ------------------------------------------------------

interface PrivSetupProps extends PrivPageProps {
  onStatusChange: (next: PrivStatus) => void;
}

/**
 * First-time setup: the honest two-sentence explanation, the credential
 * choice, and the Recovery Kit step — either the account regenerate flow
 * (ONE new code that opens both, shown exactly once, above the page: see
 * `newRecoveryCode.tsx`) or the informed opt-out with the
 * dead-end named and confirmed. `AuthGate`'s visual shell, so the screen
 * that guards the most sensitive data looks like the one that guards the
 * account.
 */
export function PrivSetup({ profileId, onStatusChange, onNewRecoveryCode }: PrivSetupProps) {
  const s = strings.priv.setup;
  const [useAccountPasscode, setUseAccountPasscode] = useState(false);
  const [credential, setCredential] = useState("");
  const [confirm, setConfirm] = useState("");
  const [regenerateKit, setRegenerateKit] = useState(true);
  const [optOutConfirmed, setOptOutConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Asked when the notes of another profile would lose the present code.
  const [codeLoss, setCodeLoss] = useState(NOT_ASKED);
  const [lockedForMs, setLockedForMs] = useState(0);

  useCountdown(lockedForMs, setLockedForMs);

  async function submit(answer: PrivCodeLossAnswer): Promise<void> {
    if (submitting || lockedForMs > 0) return;
    setError(null);
    if (!useAccountPasscode) {
      if (!passcodeMeetsPolicy(credential)) {
        setError(s.weak);
        return;
      }
      if (credential !== confirm) {
        setError(s.mismatch);
        return;
      }
    }
    if (!regenerateKit && !optOutConfirmed) {
      setError(s.kitOptOutNote);
      return;
    }
    setSubmitting(true);
    try {
      const result = await window.nexus.privSetup(
        profileId,
        credential,
        useAccountPasscode,
        regenerateKit,
        answer,
      );
      if (result.ok) {
        setCodeLoss(NOT_ASKED);
        if (result.recoveryCode !== null) onNewRecoveryCode(result.recoveryCode);
        onStatusChange(result.status);
        return;
      }
      const asked = askedAfter(codeLoss, result.reason);
      if (asked !== null) {
        setCodeLoss(asked);
        return;
      }
      switch (result.reason) {
        case "alreadySetUp":
          setError(s.alreadySetUp);
          onStatusChange(await window.nexus.privStatus(profileId));
          return;
        case "weakCredential":
          setError(s.weak);
          return;
        case "wrongPasscode":
          setError(strings.auth.error.wrongPasscode);
          return;
        case "throttled":
          setError(strings.auth.error.throttled);
          setLockedForMs(result.lockedForMs);
          return;
      }
    } catch (submitError) {
      setError(strings.auth.error.generic);
      console.error("Nexus: private setup failed:", submitError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="priv priv--center">
      <div className="auth priv__gate">
        <Card className="auth__card">
          <div className="auth__shell">
            <PrivGateMark />
            <form
              className="auth__form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit(answerTo(codeLoss));
              }}
            >
              <h1 className="auth__title">{s.title}</h1>
              <p className="nx-hint nx-hint--prose">{s.intro}</p>
              <p className="nx-hint nx-hint--prose">{s.introSecond}</p>

              <fieldset className="priv__choice" role="radiogroup" aria-label={s.credentialLabel}>
                <legend className="nx-hint nx-hint--prose">{s.credentialLabel}</legend>
                {/* The name is the SPAN, not the label. A wrapping label takes
                    its entire text content as the control's accessible name, so
                    „Zasebna šifra za Privatno" and the sentence describing it
                    arrived as ONE utterance — the defect `check:names` exists
                    for, and the same one UČENJE's two daily caps had. The label
                    still wraps, because `cursor: pointer` on the whole row is
                    what makes it clickable anywhere; `aria-labelledby` is what
                    keeps the note out of the name.

                    Both halves are needed, and the second is the one worth
                    stating: `aria-labelledby` REPLACES the label's text rather
                    than filtering it. Naming the span alone would have traded a
                    concatenated name for a silent note — the reader would hear
                    „Zasebna šifra za Privatno" and never the sentence saying
                    what it costs. `aria-describedby` at the hint gives it back
                    in its own role, which is the role ARIA has for exactly this
                    arrangement: name above, control, explanation below. */}
                <label className={choiceRowClass(!useAccountPasscode)}>
                  <input
                    className="nx-radio"
                    type="radio"
                    name="priv-credential"
                    aria-labelledby="priv-cred-separate"
                    aria-describedby="priv-cred-separate-note"
                    checked={!useAccountPasscode}
                    onChange={() => setUseAccountPasscode(false)}
                  />
                  <span className="priv__choice-text">
                    <span className="priv__choice-name" id="priv-cred-separate">
                      {s.useSeparate}
                    </span>
                    <span className="nx-hint" id="priv-cred-separate-note">
                      {s.useSeparateNote}
                    </span>
                  </span>
                </label>
                <label className={choiceRowClass(useAccountPasscode)}>
                  <input
                    className="nx-radio"
                    type="radio"
                    name="priv-credential"
                    aria-labelledby="priv-cred-account"
                    aria-describedby="priv-cred-account-note"
                    checked={useAccountPasscode}
                    onChange={() => setUseAccountPasscode(true)}
                  />
                  <span className="priv__choice-text">
                    <span className="priv__choice-name" id="priv-cred-account">
                      {s.useAccountPasscode}
                    </span>
                    <span className="nx-hint" id="priv-cred-account-note">
                      {s.useAccountPasscodeNote}
                    </span>
                  </span>
                </label>
              </fieldset>

              {useAccountPasscode ? (
                <TextField
                  type="password"
                  label={s.accountPasscodeLabel}
                  placeholder={s.accountPasscodePlaceholder}
                  value={credential}
                  required
                  onChange={(event) => setCredential(event.target.value)}
                />
              ) : (
                <>
                  <TextField
                    type="password"
                    label={s.passphraseLabel}
                    placeholder={s.passphrasePlaceholder}
                    value={credential}
                    required
                    onChange={(event) => setCredential(event.target.value)}
                  />
                  <TextField
                    type="password"
                    label={s.confirmLabel}
                    placeholder={s.confirmPlaceholder}
                    value={confirm}
                    required
                    onChange={(event) => setConfirm(event.target.value)}
                  />
                </>
              )}

              <fieldset className="priv__choice" role="radiogroup" aria-label={s.kitLabel}>
                <legend className="nx-hint nx-hint--prose">{s.kitLabel}</legend>
                <label className={choiceRowClass(regenerateKit)}>
                  <input
                    className="nx-radio"
                    type="radio"
                    name="priv-kit"
                    aria-labelledby="priv-kit-regenerate"
                    aria-describedby="priv-kit-regenerate-note"
                    checked={regenerateKit}
                    onChange={() => setRegenerateKit(true)}
                  />
                  <span className="priv__choice-text">
                    <span className="priv__choice-name" id="priv-kit-regenerate">
                      {s.kitRegenerate}
                    </span>
                    <span className="nx-hint" id="priv-kit-regenerate-note">
                      {s.kitRegenerateNote}
                    </span>
                  </span>
                </label>
                <label className={choiceRowClass(!regenerateKit)}>
                  <input
                    className="nx-radio"
                    type="radio"
                    name="priv-kit"
                    aria-labelledby="priv-kit-optout"
                    aria-describedby="priv-kit-optout-note"
                    checked={!regenerateKit}
                    onChange={() => {
                      setRegenerateKit(false);
                      setCodeLoss(NOT_ASKED);
                    }}
                  />
                  <span className="priv__choice-text">
                    <span className="priv__choice-name" id="priv-kit-optout">
                      {s.kitOptOut}
                    </span>
                    <span className="nx-hint" id="priv-kit-optout-note">
                      {s.kitOptOutNote}
                    </span>
                  </span>
                </label>
              </fieldset>
              {!regenerateKit && (
                <Checkbox
                  checked={optOutConfirmed}
                  onChange={(event) => setOptOutConfirmed(event.target.checked)}
                >
                  {s.kitOptOutConfirm}
                </Checkbox>
              )}

              {codeLoss.loss !== null && <Notice kind="danger" message={authErrorMessage(codeLoss.loss)} />}
              {asksForCode(codeLoss) && <PresentCodeField question={codeLoss} onChange={setCodeLoss} />}
              {lockedForMs > 0 && (
                <p className="nx-hint nx-hint--prose">
                  {strings.auth.unlock.retryPrefix} {formatCountdown(lockedForMs)}
                </p>
              )}
              {error != null && (
                <p className="auth__error" role="alert">
                  {error}
                </p>
              )}
              <Button
                type="submit"
                variant="primary"
                disabled={
                  submitting ||
                  lockedForMs > 0 ||
                  (!regenerateKit && !optOutConfirmed) ||
                  (asksForCode(codeLoss) && codeLoss.presentCode === "")
                }
              >
                {s.submit}
              </Button>
              {codeLoss.loss !== null && (
                <Button
                  type="button"
                  variant="danger"
                  disabled={submitting || lockedForMs > 0}
                  onClick={() => void submit("accept")}
                >
                  {strings.settings.security.regenerateAnyway}
                </Button>
              )}
            </form>
          </div>
        </Card>
      </div>
    </div>
  );
}

// --- Lock screen -------------------------------------------------------------

interface PrivLockScreenProps {
  profileId: string;
  status: PrivStatus;
  onStatusChange: (next: PrivStatus) => void;
}

/**
 * Set up but locked. It opens on the password, or on the recovery code where only that code can open the section (the
 * account was opened with its recovery kit on another computer). One wait for both: they share main's attempt counter.
 */
function PrivLockScreen(props: PrivLockScreenProps) {
  const face = lockFace(props.status);
  const [way, setWay] = useState(face.first);
  const [lockedForMs, setLockedForMs] = useState(0);
  useCountdown(lockedForMs, setLockedForMs);
  const wait = { lockedForMs, onLockedFor: setLockedForMs };

  return (
    <div className="priv priv--center">
      <div className="auth priv__gate">
        <Card className="auth__card">
          <div className="auth__shell">
            <PrivGateMark />
            {way === "code" && face.offersCode ? (
              <PrivCodeForm {...props} {...wait} onBack={() => setWay("password")} />
            ) : (
              <PrivPasswordForm
                {...props}
                {...wait}
                note={face.note}
                onUseCode={face.offersCode ? () => setWay("code") : null}
              />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

interface PrivWaitProps {
  lockedForMs: number;
  onLockedFor: (ms: number) => void;
}

/** What both forms end in: the wait while throttled, and the last refusal. */
function PrivFormAnswer({ lockedForMs, error }: { lockedForMs: number; error: string | null }) {
  return (
    <>
      {lockedForMs > 0 && (
        <p className="nx-hint nx-hint--prose">
          {strings.auth.unlock.retryPrefix} {formatCountdown(lockedForMs)}
        </p>
      )}
      {error != null && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

interface PrivPasswordFormProps extends PrivLockScreenProps, PrivWaitProps {
  note: string | null;
  onUseCode: (() => void) | null;
}

/**
 * The section's own credential. After a refused ACCOUNT passcode a second field asks for the previous one: a section that
 * was locked when only the account's passcode changed still opens with it, and main then sets it to the present one.
 */
export function PrivPasswordForm({
  profileId,
  status,
  onStatusChange,
  lockedForMs,
  onLockedFor,
  note,
  onUseCode,
}: PrivPasswordFormProps) {
  const s = strings.priv.lock;
  const [credential, setCredential] = useState("");
  const [previous, setPrevious] = useState("");
  const [refused, setRefused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = status.usesAccountPasscode;
  const asksPrevious = account && refused;
  const previousHintId = useId();

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting || lockedForMs > 0) return;
    setError(null);
    setSubmitting(true);
    try {
      const result =
        asksPrevious && previous !== ""
          ? await window.nexus.privReopen(profileId, {
              with: "previousPasscode",
              previousPasscode: previous,
              newCredential: credential,
            })
          : await window.nexus.privUnlock(profileId, credential);
      if (result.ok) {
        if (!result.status.unlocked) {
          // Locked in the meantime. This form stays, so what was typed must not.
          setCredential("");
          setPrevious("");
          setError(s.lockedMeanwhile);
        }
        onStatusChange(result.status);
        return;
      }
      switch (result.reason) {
        case "notSetUp":
          onStatusChange(await window.nexus.privStatus(profileId));
          return;
        case "wrongCredential":
          setError(account ? s.wrongPasscode : s.wrongCredential);
          setRefused(true);
          return;
        case "throttled":
          setError(strings.auth.error.throttled);
          onLockedFor(result.lockedForMs);
          return;
        default:
          setError(reopenErrorMessage(result.reason));
          return;
      }
    } catch (unlockError) {
      setError(s.error);
      console.error("Nexus: failed to unlock the private section:", unlockError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="auth__form" onSubmit={(event) => void submit(event)}>
      <h1 className="auth__title">{s.title}</h1>
      <p className="nx-hint nx-hint--prose">
        {note ?? (account ? s.descriptionAccount : s.description)}
      </p>
      <TextField
        type="password"
        label={account ? s.fieldLabelAccount : s.fieldLabel}
        placeholder={account ? s.placeholderAccount : s.placeholder}
        value={credential}
        autoFocus
        required
        disabled={lockedForMs > 0}
        onChange={(event) => setCredential(event.target.value)}
      />
      {asksPrevious && (
        <>
          <p id={previousHintId} className="nx-hint nx-hint--prose">
            {s.previousHint}
          </p>
          <TextField
            type="password"
            label={s.previousLabel}
            placeholder={s.previousPlaceholder}
            aria-describedby={previousHintId}
            value={previous}
            disabled={lockedForMs > 0}
            onChange={(event) => setPrevious(event.target.value)}
          />
        </>
      )}
      <PrivFormAnswer lockedForMs={lockedForMs} error={error} />
      <Button type="submit" variant="primary" disabled={submitting || lockedForMs > 0}>
        {s.submit}
      </Button>
      {onUseCode !== null && (
        <Button variant="ghost" size="sm" type="button" onClick={onUseCode}>
          {s.useCode}
        </Button>
      )}
    </form>
  );
}

/**
 * The way in with the recovery code, and what opens the section after it: a new password, or the account passcode where
 * the section uses that one. The code lives in this form's own state only, which goes when the section opens or the
 * person steps back.
 */
export function PrivCodeForm({
  profileId,
  status,
  onStatusChange,
  lockedForMs,
  onLockedFor,
  onBack,
}: PrivLockScreenProps & PrivWaitProps & { onBack: () => void }) {
  const s = strings.priv.lock;
  const setup = strings.priv.setup;
  const [code, setCode] = useState("");
  const [credential, setCredential] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = status.usesAccountPasscode;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting || lockedForMs > 0) return;
    const problem = codeFormProblem(status, credential, confirm);
    setError(problem);
    if (problem !== null) return;
    setSubmitting(true);
    try {
      const result = await window.nexus.privReopen(profileId, {
        with: "recoveryCode",
        recoveryCode: code,
        newCredential: credential,
      });
      if (result.ok) {
        if (!result.status.unlocked) {
          // As in the form for the password.
          setCode("");
          setCredential("");
          setConfirm("");
          setError(s.lockedMeanwhile);
        }
        onStatusChange(result.status);
        return;
      }
      if (result.reason === "notSetUp") {
        onStatusChange(await window.nexus.privStatus(profileId));
        return;
      }
      if (result.reason === "throttled") onLockedFor(result.lockedForMs);
      setError(reopenErrorMessage(result.reason));
    } catch (reopenError) {
      setError(s.error);
      console.error("Nexus: failed to open the private section with the recovery code:", reopenError);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="auth__form" onSubmit={(event) => void submit(event)}>
      <h1 className="auth__title">{s.codeTitle}</h1>
      <p className="nx-hint nx-hint--prose">
        {status.needsRecoveryCode ? s.codeDescriptionOtherComputer : s.codeDescription}
      </p>
      <TextField
        label={strings.auth.recovery.codeLabel}
        placeholder={strings.auth.recovery.codePlaceholder}
        value={code}
        autoFocus
        required
        disabled={lockedForMs > 0}
        onChange={(event) => setCode(event.target.value)}
      />
      <TextField
        type="password"
        label={account ? setup.accountPasscodeLabel : s.newPasswordLabel}
        placeholder={account ? setup.accountPasscodePlaceholder : setup.passphrasePlaceholder}
        value={credential}
        required
        disabled={lockedForMs > 0}
        onChange={(event) => setCredential(event.target.value)}
      />
      {!account && (
        <TextField
          type="password"
          label={setup.confirmLabel}
          placeholder={setup.confirmPlaceholder}
          value={confirm}
          required
          disabled={lockedForMs > 0}
          onChange={(event) => setConfirm(event.target.value)}
        />
      )}
      <PrivFormAnswer lockedForMs={lockedForMs} error={error} />
      <Button type="submit" variant="primary" disabled={submitting || lockedForMs > 0}>
        {s.submit}
      </Button>
      <Button variant="ghost" size="sm" type="button" onClick={onBack}>
        {strings.auth.recovery.back}
      </Button>
    </form>
  );
}

/** The throttle countdown, ticking a `lockedForMs` state down by the second — `UnlockForm`'s own arrangement, shared by both PRIV credential forms. */
function useCountdown(lockedForMs: number, onChange: Dispatch<SetStateAction<number>>): void {
  const active = lockedForMs > 0;
  useEffect(() => {
    if (!active) return;
    const interval = setInterval(() => {
      onChange((previous) => Math.max(previous - 1000, 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [active, onChange]);
}

// --- The unlocked section ----------------------------------------------------

interface PrivSectionProps {
  profileId: string;
  onStatusChange: (next: PrivStatus) => void;
  /** Re-reads status from main — called after any data-call failure, since the likeliest cause is a lock underneath this page. */
  onRecheck: () => void;
}

export function PrivSection({ profileId, onStatusChange, onRecheck }: PrivSectionProps) {
  const s = strings.priv.section;
  const [entries, setEntries] = useState<PrivNoteListEntry[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [listError, setListError] = useState(false);
  const [query, setQuery] = useState("");
  // Ranked ids for the ACTIVE query, or null while nothing is typed.
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PrivNoteListEntry | null>(null);
  const [pendingMoveOut, setPendingMoveOut] = useState<PrivNoteListEntry | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  // The notice that says whether what was copied leaves the clipboard again (PRIV-012), up for as long as main waits.
  const [copyNotice, setCopyNotice] = useState<"clears" | "stays" | null>(null);
  const copyNoticeTimer = useRef<number | null>(null);

  const loadEntries = useCallback(async () => {
    try {
      setEntries(await window.nexus.privList(profileId));
      setListError(false);
    } catch (error) {
      setListError(true);
      console.error("Nexus: failed to list private notes:", error);
      onRecheck();
    }
  }, [profileId, onRecheck]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  // The quiet in-section search (title-tier results): ranked ids from main's
  // in-memory index over decrypted envelopes, re-run as the query settles.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setSearchIds(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const ids = await window.nexus.privSearch(profileId, trimmed);
          if (!cancelled) setSearchIds(ids);
        } catch (error) {
          console.error("Nexus: private search failed:", error);
          if (!cancelled) onRecheck();
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, profileId, onRecheck]);

  const lock = useCallback(async () => {
    // DC-149: the lock drops the key the open note's write is sealed under.
    await flushOpenEditors();
    try {
      await window.nexus.privLock();
      onStatusChange(await window.nexus.privStatus(profileId));
    } catch (error) {
      console.error("Nexus: failed to lock the private section:", error);
      onRecheck();
    }
  }, [onStatusChange, profileId, onRecheck]);

  async function create(): Promise<void> {
    try {
      // A fresh note is an EMPTY document sealed like any other — the doc is
      // created here only to encode a genuine (if tiny) Yjs state.
      const doc = new Y.Doc();
      const state = Y.encodeStateAsUpdate(doc);
      doc.destroy();
      let base64 = "";
      for (const byte of state) base64 += String.fromCharCode(byte);
      const { id } = await window.nexus.privWrite(profileId, null, {
        title: "",
        yjsState: btoa(base64),
        plaintext: "",
        attachments: [],
      });
      await loadEntries();
      setSelectedId(id);
    } catch (error) {
      setListError(true);
      console.error("Nexus: failed to create a private note:", error);
      onRecheck();
    }
  }

  async function confirmDelete(entry: PrivNoteListEntry): Promise<void> {
    setDialogBusy(true);
    setDialogError(null);
    try {
      await window.nexus.privDelete(profileId, entry.id);
      if (selectedId === entry.id) setSelectedId(null);
      setPendingDelete(null);
      await loadEntries();
    } catch (error) {
      setDialogError(strings.priv.deleteDialog.error);
      console.error("Nexus: failed to delete a private note:", error);
      onRecheck();
    } finally {
      setDialogBusy(false);
    }
  }

  async function confirmMoveOut(entry: PrivNoteListEntry): Promise<void> {
    setDialogBusy(true);
    setDialogError(null);
    try {
      const result = await crossPrivateLine(window.nexus.privMoveOut(profileId, entry.id));
      if (!result.ok) {
        setDialogError(
          result.reason === "file-too-large"
            ? strings.priv.moveOutDialog.fileTooLarge
            : strings.priv.moveOutDialog.tooLarge,
        );
        return;
      }
      if (selectedId === entry.id) setSelectedId(null);
      setPendingMoveOut(null);
      await loadEntries();
    } catch (error) {
      setDialogError(strings.priv.moveOutDialog.error);
      console.error("Nexus: failed to move a private note out:", error);
      onRecheck();
    } finally {
      setDialogBusy(false);
    }
  }

  /**
   * Every copy or cut that takes text of the section along is reported to main,
   * which takes it off the clipboard again (PRIV-012, `main/privClipboard.ts`); a
   * page may not write there without a press. The notice belongs to this page
   * alone: leaving it, or locking the section, changes nothing about the clearing.
   */
  const onPrivateCopy = useCallback(async () => {
    const clears = await window.nexus.privClipboardCopied().catch((error: unknown) => {
      console.error("Nexus: the copied text will not be cleared from the clipboard:", error);
      return false;
    });
    if (copyNoticeTimer.current !== null) window.clearTimeout(copyNoticeTimer.current);
    setCopyNotice(clears ? "clears" : "stays");
    copyNoticeTimer.current = window.setTimeout(() => setCopyNotice(null), PRIV_CLIPBOARD_CLEAR_MS);
  }, []);

  const section = useRef<HTMLDivElement>(null);
  const copies = useRef<PrivateCopyWatch | null>(null);
  useEffect(() => {
    if (section.current === null) return;
    const watch = watchPrivateCopies(document, section.current, () => void onPrivateCopy());
    copies.current = watch;
    return watch.stop;
  }, [onPrivateCopy]);
  const throughSection = (event: ClipboardEvent): void => copies.current?.through(event.nativeEvent);

  const keepOnClipboard = useCallback(() => {
    void window.nexus.privClipboardKeep().then(
      () => setCopyNotice(null),
      (error: unknown) => console.error("Nexus: the clipboard is cleared all the same:", error),
    );
  }, []);

  useEffect(
    () => () => {
      if (copyNoticeTimer.current !== null) window.clearTimeout(copyNoticeTimer.current);
    },
    [],
  );

  // The visible list: every entry, or — while a query is active — the ranked
  // matches in rank order (unreadable rows are unsearchable by construction).
  const visible =
    entries === null
      ? null
      : searchIds === null
        ? entries
        : searchIds
            .map((id) => entries.find((entry) => entry.id === id))
            .filter((entry): entry is PrivNoteListEntry => entry !== undefined);
  const listState: AsyncState<PrivNoteListEntry[]> = listError
    ? { status: "failed" }
    : visible === null
      ? { status: "loading" }
      : { status: "ready", data: visible };

  return (
    <div className="priv" ref={section} onCopy={throughSection} onCut={throughSection}>
      <PageHeader
        title={moduleName("priv")}
        sigil="priv"
        actions={
          <>
            <TextField
              className="priv__search"
              value={query}
              aria-label={s.searchLabel}
              placeholder={s.searchPlaceholder}
              onChange={(event) => setQuery(event.target.value)}
            />
            {/* The persistent manual lock — the header's one promise (ADR-057 §5). */}
            <Button size="sm" onClick={() => void lock()}>
              {s.lockNow}
            </Button>
            <ModuleSettingsGear moduleId="priv" />
          </>
        }
      />

      {/* Every other module got a signature graphic in this pass; this one
          deliberately did not (see the string's own comment), and says so rather
          than leaving a gap someone reads as an oversight. Only meaningful once
          inside, so it lives here rather than on the setup or lock screen.

          It is set as a STATED PRINCIPLE — prose leading, with the section's own
          mark beside it — rather than as the plain hint the app uses for
          „učitavanje…". A sentence about why a whole class of picture does not
          exist is not a status line, and dressed as one it reads like an apology
          for a missing feature. The sentence itself is untouched. */}
      <p className="nx-hint nx-hint--prose priv__no-chart">
        <span className="priv__no-chart-mark" aria-hidden="true">
          <Icon name="priv" size={18} />
        </span>
        {strings.priv.noChartNote}
      </p>

      {/* Dismissing hides the offer only: the clear stays armed, as the notice says. */}
      {copyNotice !== null && (
        <Toast
          message={copyNotice === "clears" ? strings.priv.clipboard.notice : strings.priv.clipboard.noticeStays}
          undo={
            copyNotice === "clears"
              ? { label: strings.priv.clipboard.cancel, onUndo: keepOnClipboard }
              : undefined
          }
          dismissLabel={strings.priv.clipboard.dismiss}
          onDismiss={() => setCopyNotice(null)}
        />
      )}

      <div className="priv__body">
        <div className="note__list-pane">
          <Button variant="primary" className="note__new" onClick={() => void create()}>
            {s.newNote}
          </Button>
          <AsyncSurface
            state={listState}
            loadingLabel={strings.app.loading}
            failureTitle={s.loadErrorTitle}
            failureMessage={s.loadError}
            retry={{ label: s.retry, onClick: () => void loadEntries() }}
            loadingRows={6}
          >
            {(rows) =>
              rows.length === 0 ? (
                // The section being empty and a query matching nothing are different
                // states and get different shapes: the mark says „this section holds
                // nothing", a quiet line says „that search found nothing". The inline
                // shape folds title and description onto one line, so the search case
                // passes its sentence AS the title rather than behind „Nema privatnih
                // beležaka", which would not even be true — they are there, the query
                // missed them. The search case takes no clear-search action, unlike the
                // note and file lists: the search field is in this page's header, one
                // press away, and a second control would only repeat it.
                searchIds === null ? (
                  <EmptyState sigil="priv" title={s.emptyTitle} description={s.emptyDescription} />
                ) : (
                  <EmptyState variant="inline" title={s.searchEmpty} />
                )
              ) : (
                // Deliberately UNGROUPED, unlike the NOTE list. Grouping this one by
                // date would draw the shape of when the private notes are written
                // across the pane — the very picture `noChartNote` explains the
                // absence of, arrived at through the list instead of through a chart.
                <ul className="note__list">
                  {rows.map((entry) => (
                    <li key={entry.id} className="note__item-row">
                      {entry.unreadable ? (
                        // A named dead row: the container no longer opens, and a
                        // click could only show an error — delete is its one action.
                        <span className="note__item priv__item--dead">
                          <span className="note__item-title">{s.unreadable}</span>
                          <span className="note__item-meta">
                            <span className="note__item-date">
                              {formatNoteDate(entry.updatedAt)}
                            </span>
                          </span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className={
                            entry.id === selectedId ? "note__item note__item--active" : "note__item"
                          }
                          aria-current={entry.id === selectedId ? "true" : undefined}
                          onClick={() => setSelectedId(entry.id)}
                        >
                          <span className="note__item-title">{displayTitle(entry)}</span>
                          <span className="note__item-meta">
                            <span className="note__item-date">
                              {formatNoteDate(entry.updatedAt)}
                            </span>
                          </span>
                        </button>
                      )}
                      {/* The NOTE row's own „⋯", not two 11px text buttons hanging
                          off the end of every row. `section.noteMenuLabel` had been
                          written for exactly this and never used — the two note
                          surfaces are meant to be one shape, and „premesti"/„obriši"
                          spelled out on fifty rows is the opposite of that. */}
                      <NotePopover label={s.noteMenuLabel} triggerClassName="note__row-menu">
                        {(close) => (
                          <>
                            {!entry.unreadable && (
                              <button
                                className="note__menu-item"
                                role="menuitem"
                                type="button"
                                onClick={() => {
                                  setDialogError(null);
                                  setPendingMoveOut(entry);
                                  close();
                                }}
                              >
                                {s.moveOut}
                              </button>
                            )}
                            <button
                              className="note__menu-item note__menu-item--danger"
                              role="menuitem"
                              type="button"
                              onClick={() => {
                                setDialogError(null);
                                setPendingDelete(entry);
                                close();
                              }}
                            >
                              {s.deleteLabel}
                            </button>
                          </>
                        )}
                      </NotePopover>
                    </li>
                  ))}
                </ul>
              )
            }
          </AsyncSurface>
        </div>

        <div className="note__editor-pane">
          {selectedId !== null ? (
            <PrivNoteEditor
              key={selectedId}
              profileId={profileId}
              noteId={selectedId}
              onSaved={() => void loadEntries()}
              onMaybeLocked={onRecheck}
            />
          ) : (
            <div className="note__editor-empty">
              <EmptyState
                sigil="priv"
                title={s.noSelectionTitle}
                description={s.noSelectionDescription}
              />
            </div>
          )}
        </div>
      </div>

      {pendingDelete !== null && (
        <TypedConfirmDialog
          title={strings.priv.deleteDialog.title}
          name={displayTitle(pendingDelete)}
          warning={strings.priv.deleteDialog.warning}
          confirmLabel={strings.priv.deleteDialog.confirmLabel}
          confirmPlaceholder={strings.priv.deleteDialog.confirmPlaceholder}
          confirmValue={displayTitle(pendingDelete)}
          submitLabel={strings.priv.deleteDialog.submit}
          cancelLabel={strings.priv.deleteDialog.cancel}
          error={dialogError}
          busy={dialogBusy}
          danger
          onConfirm={() => void confirmDelete(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {pendingMoveOut !== null && (
        <TypedConfirmDialog
          title={strings.priv.moveOutDialog.title}
          name={displayTitle(pendingMoveOut)}
          warning={strings.priv.moveOutDialog.warning}
          confirmLabel={strings.priv.moveOutDialog.confirmLabel}
          confirmPlaceholder={strings.priv.moveOutDialog.confirmPlaceholder}
          confirmValue={displayTitle(pendingMoveOut)}
          submitLabel={strings.priv.moveOutDialog.submit}
          cancelLabel={strings.priv.moveOutDialog.cancel}
          error={dialogError}
          busy={dialogBusy}
          onConfirm={() => void confirmMoveOut(pendingMoveOut)}
          onCancel={() => setPendingMoveOut(null)}
        />
      )}
    </div>
  );
}
