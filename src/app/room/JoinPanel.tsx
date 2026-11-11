/**
 * Room entry screen: the room link to copy, then "Who are you in this tab?"
 * with Alice and Bob offered as cards and a free pseudo, then "Enter as …".
 * A folded "Advanced role: the intruder" section offers the third card: the
 * intruder of the interception demo, with the participant it impersonates
 * and what choosing it sets off.
 *
 * Exposes `JoinPanel`, its props, `IntruderRefusal` and `isIntruderRefusal`.
 * Owns the form only: it validates the pseudo (and the target) against the
 * shared format and hands them to `onJoin`; generating the keys and
 * connecting belong to the engine, whose progress comes back as `progress`
 * while the button shows its loading state. A pseudo refused by the relay
 * comes back as `takenPseudo`, an intruder declaration it refused as
 * `refusal`. The pseudos of the intruder (one per language) are kept for that
 * role: a member cannot take them, so a refusal of the intruder's pseudo as
 * taken always means the room already has its intruder.
 */
import { useId, useRef, useState } from 'react';
import type { ReactNode, SubmitEvent } from 'react';

import type { EngineCloseReason } from '../../features/conversation/index.ts';

import { Button, Icon, RadioCard, TextField } from '../../components/ui/index.ts';
import { DICTIONARIES, useStrings } from '../strings.ts';
import { HomeLayout } from '../home/HomeLayout.tsx';
import {
  PSEUDO_MAX_LENGTH,
  PSEUDO_SUGGESTIONS,
  validatePseudo,
  type PseudoProblem,
} from './room-view.ts';
import { RoomLink } from './RoomLink.tsx';

/** Value of the "other pseudo" card, outside the pseudo format so it never clashes. */
const OTHER_CHOICE = '*other';

/** Value of the intruder card, outside the pseudo format as well. */
const INTRUDER_CHOICE = '*intruder';

/**
 * Pseudos of the intruder in every language. The intruder card always uses
 * one of them; the free pseudo refuses them, so only an intruder holds one.
 */
const INTRUDER_PSEUDOS: readonly string[] = Object.values(DICTIONARIES).map(
  (dictionary) => dictionary.join.intruder.pseudo,
);

/**
 * Why the form refuses what was chosen, before anything is sent: a pseudo
 * problem of the shared format, a free pseudo reserved for the intruder
 * (`reserved`), or an intruder aimed at its own pseudo (`self`).
 */
type EntryProblem = PseudoProblem | 'reserved' | 'self';

/** Relay codes that refuse an intruder's registration. */
const INTRUDER_REFUSALS = [
  'INVALID_INTRUDER_TARGET',
  'INTRUDER_ALREADY_PRESENT',
  'ROLE_MISMATCH',
] as const;

/**
 * Why the relay refused an intruder declaration: the target is not
 * registered in the room, the room already has its intruder, or the pseudo
 * is registered with another role or target.
 */
export type IntruderRefusal = (typeof INTRUDER_REFUSALS)[number];

/**
 * Tells whether a refusal code of the relay concerns the intruder role.
 *
 * @param code - Code of a `rejected` close reason.
 * @returns Whether the entry form explains it.
 */
export function isIntruderRefusal(
  code: Extract<EngineCloseReason, { kind: 'rejected' }>['code'],
): code is IntruderRefusal {
  return (INTRUDER_REFUSALS as readonly string[]).includes(code);
}

/** Props of `JoinPanel`. */
export interface JoinPanelProps {
  /** Identifier of the room being entered. */
  readonly roomId: string;
  /** Whether the visitor just created the room (greets with "Room created"). */
  readonly roomCreated: boolean;
  /**
   * Called when the visitor enters the room, with a valid pseudo and, for
   * the intruder role, the valid pseudo of its target (`null` otherwise).
   */
  readonly onJoin: (pseudo: string, intruderTarget: string | null) => void;
  /**
   * Progress sentence while keys are generated and published; when set, the
   * form is locked and the button shows its loading state.
   */
  readonly progress?: string | null;
  /** Pseudo the relay refused as taken, to explain and let the visitor pick another. */
  readonly takenPseudo?: string | null;
  /**
   * While joining, the outage that keeps the tab from the relay (attempts
   * going on, attempts stopped, daily quota), shown under the button.
   */
  readonly outage?: ReactNode;
  /**
   * Intruder declaration the relay refused: the code, the pseudo and the
   * target that were sent. The intruder card starts chosen, with the reason.
   */
  readonly refusal?: {
    readonly code: IntruderRefusal;
    readonly pseudo: string;
    readonly target: string | null;
  } | null;
}

/**
 * Renders the entry steps inside the home layout.
 *
 * @returns The entry screen.
 */
export function JoinPanel({
  roomId,
  roomCreated,
  onJoin,
  progress = null,
  takenPseudo = null,
  outage = null,
  refusal = null,
}: JoinPanelProps) {
  const strings = useStrings();
  const radioName = useId();
  const targetName = useId();
  const customRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  // A refused pseudo starts selected, so its explanation shows (a reload or
  // a duplicated tab lands here directly); otherwise the creator usually
  // plays Alice and whoever opens a shared link, Bob.
  const [choice, setChoice] = useState<string>(() => {
    if (refusal !== null) {
      return INTRUDER_CHOICE;
    }
    if (takenPseudo !== null) {
      return (PSEUDO_SUGGESTIONS as readonly string[]).includes(takenPseudo)
        ? takenPseudo
        : OTHER_CHOICE;
    }
    return roomCreated ? PSEUDO_SUGGESTIONS[0] : PSEUDO_SUGGESTIONS[1];
  });
  const [custom, setCustom] = useState(() =>
    takenPseudo !== null && !(PSEUDO_SUGGESTIONS as readonly string[]).includes(takenPseudo)
      ? takenPseudo
      : '',
  );
  const [problem, setProblem] = useState<EntryProblem | null>(null);
  // The intruder's target: one of the suggested pseudos, or another one typed in.
  const [targetChoice, setTargetChoice] = useState<string>(() => {
    const target = refusal?.target ?? PSEUDO_SUGGESTIONS[1];
    return (PSEUDO_SUGGESTIONS as readonly string[]).includes(target) ? target : OTHER_CHOICE;
  });
  const [customTarget, setCustomTarget] = useState(() => {
    const target = refusal?.target ?? '';
    return (PSEUDO_SUGGESTIONS as readonly string[]).includes(target) ? '' : target;
  });
  const [targetProblem, setTargetProblem] = useState<EntryProblem | null>(null);
  const busy = progress !== null;

  const isOther = choice === OTHER_CHOICE;
  const isIntruder = choice === INTRUDER_CHOICE;
  const customPseudo = custom.trim();
  const chosenPseudo = isIntruder ? strings.join.intruder.pseudo : isOther ? customPseudo : choice;
  const chosenTarget = targetChoice === OTHER_CHOICE ? customTarget.trim() : targetChoice;
  // A refusal stays visible only while the refused pseudo is still the one chosen.
  const showTaken = takenPseudo !== null && !busy && chosenPseudo === takenPseudo;
  const showRefusal = refusal !== null && !busy && isIntruder && chosenPseudo === refusal.pseudo;
  const buttonLabel =
    isOther && (customPseudo === '' || validatePseudo(customPseudo) !== null)
      ? strings.join.enterGeneric
      : strings.join.enter(chosenPseudo);

  /**
   * Validates the chosen pseudo and hands it over.
   *
   * @param event - Form submission.
   */
  function handleSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (busy) {
      return;
    }
    const pseudo = chosenPseudo;
    const found =
      validatePseudo(pseudo) ?? (isOther && INTRUDER_PSEUDOS.includes(pseudo) ? 'reserved' : null);
    setProblem(found);
    if (found !== null) {
      customRef.current?.focus();
      return;
    }
    if (!isIntruder) {
      onJoin(pseudo, null);
      return;
    }
    // The relay refuses an intruder that targets itself: say it here, in those words.
    const targetFound = chosenTarget === pseudo ? 'self' : validatePseudo(chosenTarget);
    setTargetProblem(targetFound);
    if (targetFound !== null) {
      targetRef.current?.focus();
      return;
    }
    onJoin(pseudo, chosenTarget);
  }

  /**
   * Text of an entry problem.
   *
   * @param found - The problem, or `null`.
   * @returns The sentence, or `null`.
   */
  function problemTextOf(found: EntryProblem | null): string | null {
    switch (found) {
      case null:
        return null;
      case 'empty':
        return strings.join.errors.empty;
      case 'tooLong':
        return strings.join.errors.tooLong(String(PSEUDO_MAX_LENGTH));
      case 'invalid':
        return strings.join.errors.invalid;
      case 'reserved':
        return strings.join.errors.reserved(customPseudo);
      case 'self':
        return strings.join.intruder.selfTarget;
    }
  }

  const problemText = problemTextOf(problem);
  const alertText = showTaken
    ? strings.join.errors.taken(takenPseudo)
    : showRefusal
      ? strings.join.intruder.refusals[refusal.code](refusal.pseudo, refusal.target ?? '')
      : null;

  return (
    <HomeLayout>
      <section className="step" aria-labelledby={`${radioName}-link`}>
        <h2 className="step__title" id={`${radioName}-link`}>
          {roomCreated ? (
            <span className="step__badge step__badge--done">
              <Icon name="check" size="small" />
            </span>
          ) : (
            <span className="step__badge" aria-hidden="true">
              1
            </span>
          )}
          {roomCreated ? strings.join.createdStep : strings.join.linkStep}
        </h2>
        <RoomLink roomId={roomId} />
      </section>

      <form className="step join__form" onSubmit={handleSubmit} noValidate>
        <fieldset className="join__fieldset" disabled={busy}>
          <legend className="step__title">
            <span className="step__badge step__badge--current" aria-hidden="true">
              2
            </span>
            {strings.join.pseudoStep}
          </legend>
          <div className="join__choices">
            {PSEUDO_SUGGESTIONS.map((pseudo) => {
              const texts = pseudo === 'Alice' ? strings.join.alice : strings.join.bob;
              return (
                <RadioCard
                  key={pseudo}
                  name={radioName}
                  value={pseudo}
                  checked={choice === pseudo}
                  onChange={setChoice}
                  title={texts.title}
                  description={texts.description}
                />
              );
            })}
            <RadioCard
              name={radioName}
              value={OTHER_CHOICE}
              checked={isOther}
              onChange={setChoice}
              title={strings.join.other.title}
              description={strings.join.other.description}
            />
          </div>
          {isOther ? (
            <TextField
              ref={customRef}
              label={strings.join.customLabel}
              hint={strings.join.customHint}
              error={problemText}
              value={custom}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setCustom(event.target.value);
                setProblem(null);
              }}
            />
          ) : null}
          <details className="join__advanced" open={isIntruder || undefined}>
            <summary className="join__advanced-summary">
              <Icon name="chevron" className="join__advanced-chevron" />
              {strings.join.intruder.section}
            </summary>
            <div className="join__advanced-body">
              <RadioCard
                name={radioName}
                value={INTRUDER_CHOICE}
                checked={isIntruder}
                onChange={setChoice}
                title={strings.join.intruder.title}
                description={strings.join.intruder.description}
              />
              {isIntruder ? (
                <>
                  <fieldset className="join__fieldset">
                    <legend className="join__target-legend">
                      {strings.join.intruder.targetLegend}
                    </legend>
                    <div className="join__choices">
                      {PSEUDO_SUGGESTIONS.map((pseudo) => (
                        <RadioCard
                          key={pseudo}
                          name={targetName}
                          value={pseudo}
                          checked={targetChoice === pseudo}
                          onChange={(value) => {
                            setTargetChoice(value);
                            setTargetProblem(null);
                          }}
                          title={pseudo}
                        />
                      ))}
                      <RadioCard
                        name={targetName}
                        value={OTHER_CHOICE}
                        checked={targetChoice === OTHER_CHOICE}
                        onChange={(value) => {
                          setTargetChoice(value);
                          setTargetProblem(null);
                        }}
                        title={strings.join.intruder.otherTarget}
                      />
                    </div>
                    {targetChoice === OTHER_CHOICE ? (
                      <TextField
                        ref={targetRef}
                        label={strings.join.intruder.targetLabel}
                        hint={strings.join.intruder.targetHint}
                        error={problemTextOf(targetProblem)}
                        value={customTarget}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => {
                          setCustomTarget(event.target.value);
                          setTargetProblem(null);
                        }}
                      />
                    ) : targetProblem === null ? null : (
                      <p className="step__alert">{problemTextOf(targetProblem)}</p>
                    )}
                  </fieldset>
                  <div className="join__consequences">
                    <p className="join__consequences-title">
                      <Icon name="alert" size="small" />
                      {strings.join.intruder.consequencesTitle}
                    </p>
                    <ul>
                      {strings.join.intruder
                        .consequences(
                          chosenTarget === '' ? strings.join.intruder.theTarget : chosenTarget,
                        )
                        .map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                    </ul>
                  </div>
                </>
              ) : null}
            </div>
          </details>
        </fieldset>
        <p className="step__alert" role="alert">
          {alertText}
        </p>
        <Button type="submit" variant="primary" block icon="key" loading={busy}>
          {buttonLabel}
        </Button>
        <p className="step__help">{strings.join.keysHelp}</p>
        <p className="step__status" role="status">
          {progress}
        </p>
        {outage}
      </form>
    </HomeLayout>
  );
}
