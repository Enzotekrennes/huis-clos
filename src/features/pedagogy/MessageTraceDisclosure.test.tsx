/**
 * Where the public values of a sent message are said to be: "Sent to the
 * relay" once the envelope left the tab, and an exact tag while it is still
 * in the tab, held by the capricious network or waiting for the relay.
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { STRINGS_EN } from '../../app/strings.en.ts';
import { STRINGS_FR } from '../../app/strings.fr.ts';
import type { ConversationMessage, MessageStatus } from '../conversation/index.ts';
import {
  createRoom,
  messageWithText,
  openAliceAndBob,
  settle,
  stopBuiltEngines,
} from '../conversation/testing/harness.ts';
import { LocationTag } from './CipherValue.tsx';
import { MessageTraceDisclosure } from './MessageTraceDisclosure.tsx';

afterEach(stopBuiltEngines);

/**
 * A real message Alice encrypted for Bob, with its real trace.
 *
 * @returns The message as Alice's engine holds it.
 */
async function sentByAlice(): Promise<ConversationMessage> {
  const room = createRoom();
  const { alice, bob } = await openAliceAndBob(room);
  await alice.engine.sendMessage('Bob', 'un');
  await settle(alice, bob);
  return messageWithText(alice, 'Bob', 'un');
}

/**
 * Renders the open disclosure of a sent message under a delivery status.
 *
 * @param sent - Message with its trace.
 * @param status - Delivery status to show it with.
 */
function renderSent(sent: ConversationMessage, status: MessageStatus): void {
  render(
    <MessageTraceDisclosure
      message={{ ...sent, status }}
      defaultOpen
      rejectionText={null}
      formatNumber={String}
      strings={STRINGS_FR.pedagogy}
    />,
  );
}

describe('location of the public values of a sent message', () => {
  it.each([
    ['held', 'Retenu · pas encore envoyé au relais'],
    ['pending', 'En attente · pas encore envoyé au relais'],
    ['sent', 'Envoyé au relais'],
  ] as const)('%s: header and ciphertext say "%s"', async (status, label) => {
    renderSent(await sentByAlice(), status);
    expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(2);
    if (status !== 'sent') {
      expect(screen.queryByText('Envoyé au relais')).toBeNull();
    }
  });

  it('a secret stays a secret of the tab, whatever the delivery', () => {
    render(<LocationTag secret unsent="held" strings={STRINGS_EN.pedagogy} />);
    expect(screen.getByText('Secret · stays in the tab')).toBeInTheDocument();
    expect(screen.queryByText(/not sent/)).toBeNull();
  });

  it('is translated', () => {
    render(<LocationTag secret={false} unsent="held" strings={STRINGS_EN.pedagogy} />);
    expect(screen.getByText('Held · not sent to the relay yet')).toBeInTheDocument();
  });
});
