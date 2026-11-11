/**
 * The address of the room in a read-only field, with a "Copy link" button:
 * the way to bring the second tab (or the second person) in.
 *
 * Exposes `RoomLink` and its props. The result of the copy is written next to
 * the button and announced; when the clipboard is refused, the link is
 * selected so the visitor can copy it by hand.
 */
import { useId, useRef, useState } from 'react';

import { Button, TextField } from '../../components/ui/index.ts';
import { roomPath } from '../routing/routes.ts';
import { useStrings } from '../strings.ts';
import './RoomLink.css';

/** Props of `RoomLink`. */
export interface RoomLinkProps {
  /** Identifier of the room. */
  readonly roomId: string;
  /** Whether to explain the second tab under the field; `true` by default. */
  readonly withHelp?: boolean;
}

/**
 * Renders the field, the copy button and the copy result.
 *
 * @returns The link block.
 * @remarks Writes to the clipboard when the visitor asks.
 */
export function RoomLink({ roomId, withHelp = true }: RoomLinkProps) {
  const strings = useStrings();
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultId = useId();
  const url = `${window.location.origin}${roomPath(roomId)}`;

  /** Copies the link, or selects it when the clipboard refuses. */
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      setCopyResult('copied');
    } catch {
      // Clipboard refused (permission, insecure context): hand-copy fallback.
      inputRef.current?.select();
      setCopyResult('failed');
    }
  }

  return (
    <div className="room-link">
      <TextField
        ref={inputRef}
        label={strings.join.linkLabel}
        labelHidden
        readOnly
        value={url}
        hint={withHelp ? strings.join.linkHelp : undefined}
        onFocus={(event) => {
          event.target.select();
        }}
        trailing={
          <Button
            icon="copy"
            aria-describedby={resultId}
            onClick={() => {
              void copy();
            }}
          >
            {strings.join.copy}
          </Button>
        }
      />
      <p className="room-link__result" id={resultId} role="status">
        {copyResult === 'copied' ? strings.join.copied : null}
        {copyResult === 'failed' ? strings.join.copyFailed : null}
      </p>
    </div>
  );
}
