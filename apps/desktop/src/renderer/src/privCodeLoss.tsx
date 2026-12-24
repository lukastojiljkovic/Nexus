import { Field, TextField } from "@nexus/ui";
import { PRIV_CODE_LOSSES, type PrivCodeLoss, type PrivCodeLossAnswer } from "../../shared/ipc.js";
import { strings } from "./strings.js";

/**
 * The question main asks before a new recovery code takes private notes away, as a form holds it: Settings, and the setup
 * of a private section. The present code stays here only until main has answered it.
 */
export interface CodeLossQuestion {
  loss: PrivCodeLoss | null;
  presentCode: string;
  /** What was typed is not the present code. */
  wrongCode: boolean;
}

export const NOT_ASKED: CodeLossQuestion = { loss: null, presentCode: "", wrongCode: false };

/** Whether the present code can answer it. A code that is right and does not open the notes would only be refused again. */
export function asksForCode(question: CodeLossQuestion): boolean {
  return question.loss !== null && question.loss !== "privateOtherCode";
}

/** What the form's own button sends. */
export function answerTo(question: CodeLossQuestion): PrivCodeLossAnswer {
  return asksForCode(question) ? { presentCode: question.presentCode } : null;
}

/** The question after a refusal, or null when the refusal is about something else. */
export function askedAfter(question: CodeLossQuestion, reason: string): CodeLossQuestion | null {
  const loss = PRIV_CODE_LOSSES.find((known) => known === reason);
  if (loss !== undefined) return { ...NOT_ASKED, loss };
  return reason === "wrongRecoveryCode" ? { ...question, wrongCode: true } : null;
}

export interface PresentCodeFieldProps {
  question: CodeLossQuestion;
  onChange: (next: CodeLossQuestion) => void;
}

export function PresentCodeField({ question, onChange }: PresentCodeFieldProps) {
  return (
    <Field required error={question.wrongCode ? strings.auth.error.wrongRecoveryCode : undefined}>
      <TextField
        label={strings.auth.recovery.presentCodeLabel}
        placeholder={strings.auth.recovery.codePlaceholder}
        value={question.presentCode}
        autoFocus
        onChange={(event) => onChange({ ...question, presentCode: event.target.value, wrongCode: false })}
      />
    </Field>
  );
}
