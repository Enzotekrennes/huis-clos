/**
 * The conversation screen of a room: warning strip, header, connection and
 * notice banners, then the work area with the thread and the composer.
 *
 * Exposes `ConversationScreen` and its props. Reads the host snapshot (engine
 * state, correspondent shown, unseen messages, leave progress) and calls the
 * host's actions; it never touches the protocol. The correspondent shown
 * only changes by the visitor's gesture (picker, "Show the conversation"),
 * which then moves focus into the field. Keeps one draft per correspondent
 * (text, sending state, last failure), so switching never sends a text to
 * someone else, never sends a waiting message twice, and never hides a
 * failure. The work area is the grid
 * that will hold the server view (T14): beside the thread from 1024 px,
 * docked under it from 640 to 1023 px. Until that panel exists the thread
 * takes the whole area rather than showing an empty placeholder.
 */
import { useRef, useState } from 'react';

import { Banner, Button, Dialog } from '../../components/ui/index.ts';
import type { TabIdentity } from '../../features/keystore/index.ts';
import { navigate } from '../routing/router.ts';
import { HOME_PATH } from '../routing/routes.ts';
import { useStrings } from '../strings.ts';
import { ConnectionAnnouncer, ConnectionBanner } from './ConnectionStatus.tsx';
import { Composer, EMPTY_DRAFT, type ComposerDraft } from './Composer.tsx';
import type { EngineHost, EngineSnapshot } from './engine-host.ts';
import { MessageThread } from './MessageThread.tsx';
import { RoomHeader } from './RoomHeader.tsx';
import { conversationWith } from './room-view.ts';
import './conversation.css';

/** Props of `ConversationScreen`. */
export interface ConversationScreenProps {
  /** Room and pseudo of this tab. */
  readonly identity: TabIdentity;
  /** Host of the engine, for its actions. */
  readonly host: EngineHost;
  /** Latest snapshot of the host. */
  readonly snapshot: EngineSnapshot;
  /**
   * Opens a fresh engine on the same identity. Called when the visitor
   * cancels after a failed "leave the room": the engine closed itself before
   * the erasure failed, so the tab must be brought back to life.
   */
  readonly onReopen: () => void;
}

/**
 * Renders the conversation with the correspondent shown by the host.
 *
 * @returns The full-height screen.
 */
export function ConversationScreen({
  identity,
  host,
  snapshot,
  onReopen,
}: ConversationScreenProps) {
  const strings = useStrings().room;
  const [leaveOpen, setLeaveOpen] = useState(false);
  // A Map, not an object: a pseudo may be `constructor` or `__proto__`.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ComposerDraft>>(() => new Map());
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  const { state, peer, leave: leaveState } = snapshot;
  const messages =
    peer === null || state === null ? [] : (conversationWith(state, peer.pseudo)?.messages ?? []);

  /**
   * Shows another conversation at the visitor's request and puts the focus
   * in its field, since the control that asked may disappear.
   *
   * @param pseudo - Correspondent to show.
   */
  function showConversation(pseudo: string): void {
    host.choosePeer(pseudo);
    fieldRef.current?.focus();
  }

  /**
   * Updates the draft of a correspondent.
   *
   * @param pseudo - Correspondent.
   * @param update - Computes the new draft from the current one.
   */
  function changeDraft(pseudo: string, update: (current: ComposerDraft) => ComposerDraft): void {
    setDrafts((current) =>
      new Map(current).set(pseudo, update(current.get(pseudo) ?? EMPTY_DRAFT)),
    );
  }
  const leaving = leaveState === 'leaving';

  /** Erases the local data of this identity, then goes back home. */
  async function leave(): Promise<void> {
    try {
      await host.leave();
      navigate(HOME_PATH);
    } catch (error) {
      // Shown in the dialog through the host's `leave: 'failed'`.
      console.warn('Leaving the room failed; local data was kept.', error);
    }
  }

  /** Closes the leave dialog; after a failed erasure, reopens the room. */
  function cancelLeave(): void {
    if (leaving) {
      return;
    }
    setLeaveOpen(false);
    if (leaveState === 'failed') {
      onReopen();
    }
  }

  return (
    <div className="room-screen">
      <RoomHeader
        pseudo={identity.pseudo}
        peer={peer}
        others={snapshot.others}
        onChoosePeer={host.choosePeer}
        menuToggleRef={menuToggleRef}
        onLeave={() => {
          setLeaveOpen(true);
        }}
      />
      <div className="room-screen__banners">
        <ConnectionBanner connection={state?.connection ?? null} />
        {/* Always mounted, so a banner added inside is announced. */}
        <div role="status">
          {snapshot.unseenFrom === null ? null : (
            <Banner
              tone="info"
              icon="info"
              title={strings.newMessage.title(snapshot.unseenFrom)}
              actions={
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (snapshot.unseenFrom !== null) {
                      showConversation(snapshot.unseenFrom);
                    }
                  }}
                >
                  {strings.newMessage.show}
                </Button>
              }
            />
          )}
          {snapshot.backgroundError === null ? null : (
            <Banner
              tone="warning"
              title={strings.backgroundError.title}
              actions={
                <Button variant="ghost" onClick={host.dismissBackgroundError}>
                  {strings.backgroundError.dismiss}
                </Button>
              }
            >
              <p>{strings.backgroundError.text}</p>
            </Banner>
          )}
        </div>
      </div>
      <div className="room-screen__work">
        <main className="room-screen__room">
          <h1 className="visually-hidden">
            {peer === null ? strings.headingAlone : strings.heading(peer.pseudo)}
          </h1>
          <ConnectionAnnouncer connection={state?.connection ?? null} />
          <MessageThread
            key={`thread/${peer?.pseudo ?? ''}`}
            roomId={identity.roomId}
            peer={peer}
            messages={messages}
          />
          <Composer
            peer={peer?.pseudo ?? null}
            onSend={host.sendMessage}
            draft={(peer === null ? undefined : drafts.get(peer.pseudo)) ?? EMPTY_DRAFT}
            onDraftChange={changeDraft}
            fieldRef={fieldRef}
          />
        </main>
      </div>
      <Dialog
        open={leaveOpen}
        onClose={cancelLeave}
        title={strings.leaveDialog.title}
        returnFocusRef={menuToggleRef}
        actions={
          <>
            <Button disabled={leaving} onClick={cancelLeave}>
              {strings.leaveDialog.cancel}
            </Button>
            <Button
              variant="danger"
              icon="exit"
              loading={leaving}
              onClick={() => {
                void leave();
              }}
            >
              {strings.leaveDialog.confirm}
            </Button>
          </>
        }
      >
        <p>{strings.leaveDialog.body}</p>
        <p>{strings.leaveDialog.relayNote}</p>
        <p className="room-screen__leave-error" role="alert">
          {leaveState === 'failed' ? strings.leaveDialog.failed : null}
        </p>
      </Dialog>
    </div>
  );
}
