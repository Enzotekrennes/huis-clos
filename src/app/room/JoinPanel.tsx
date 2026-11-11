/**
 * Room entry screen: the room link to copy, then "Who are you in this tab?"
 * with Alice and Bob offered as cards and a free pseudo, then "Enter as …".
 *
 * Exposes `JoinPanel` and its props. Owns the form only: it validates the
 * pseudo against the shared format and hands it to `onJoin`; generating the
 * keys and connecting belong to the engine, whose progress comes back as
 * `progress` while the button shows its loading state. A pseudo refused by
 * the relay comes back as `takenPseudo`.
 */
import { useId, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';

import { Button, Icon, RadioCard, TextField } from '../../components/ui/index.ts';
import { useStrings } from '../strings.ts';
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

/** Props of `JoinPanel`. */
export interface JoinPanelProps {
  /** Identifier of the room being entered. */
  readonly roomId: string;
  /** Whether the visitor just created the room (greets with "Room created"). */
  readonly roomCreated: boolean;
  /** Called with a valid pseudo when the visitor enters the room. */
  readonly onJoin: (pseudo: string) => void;
  /**
   * Progress sentence while keys are generated and published; when set, the
   * form is locked and the button shows its loading state.
   */
  readonly progress?: string | null;
  /** Pseudo the relay refused as taken, to explain and let the visitor pick another. */
  readonly takenPseudo?: string | null;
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
}: JoinPanelProps) {
  const strings = useStrings();
  const radioName = useId();
  const customRef = useRef<HTMLInputElement>(null);
  // A refused pseudo starts selected, so its explanation shows (a reload or
  // a duplicated tab lands here directly); otherwise the creator usually
  // plays Alice and whoever opens a shared link, Bob.
  const [choice, setChoice] = useState<string>(() => {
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
  const [problem, setProblem] = useState<PseudoProblem | null>(null);
  const busy = progress !== null;

  const isOther = choice === OTHER_CHOICE;
  const customPseudo = custom.trim();
  const chosenPseudo = isOther ? customPseudo : choice;
  // The refusal stays visible only while the refused pseudo is still the one chosen.
  const showTaken = takenPseudo !== null && !busy && chosenPseudo === takenPseudo;
  const buttonLabel =
    isOther && (customPseudo === '' || validatePseudo(customPseudo) !== null)
      ? strings.join.enterGeneric
      : strings.join.enter(isOther ? customPseudo : choice);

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
    const found = validatePseudo(pseudo);
    setProblem(found);
    if (found !== null) {
      customRef.current?.focus();
      return;
    }
    onJoin(pseudo);
  }

  const problemText =
    problem === null
      ? null
      : problem === 'empty'
        ? strings.join.errors.empty
        : problem === 'tooLong'
          ? strings.join.errors.tooLong(String(PSEUDO_MAX_LENGTH))
          : strings.join.errors.invalid;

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
        </fieldset>
        <p className="step__alert" role="alert">
          {showTaken ? strings.join.errors.taken(takenPseudo) : null}
        </p>
        <Button type="submit" variant="primary" block icon="key" loading={busy}>
          {buttonLabel}
        </Button>
        <p className="step__help">{strings.join.keysHelp}</p>
        <p className="step__status" role="status">
          {progress}
        </p>
      </form>
    </HomeLayout>
  );
}
