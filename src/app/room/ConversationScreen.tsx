/**
 * The conversation screen of a room: warning strip, header, connection and
 * notice banners, then the work area with the thread and the composer.
 *
 * Exposes `ConversationScreen` and its props. Reads the host snapshot (engine
 * state, correspondent shown, unseen messages, leave progress) and calls the
 * host's actions; it never touches the protocol. Once a conversation is
 * shown, it changes only by the visitor's choice (picker or "Show the
 * conversation"; only the latter moves focus, into the field) or when its
 * correspondent leaves the participant list. Keeps one draft per
 * correspondent (text, sending state, last failure), so switching never
 * sends a text to someone else, never sends a waiting message twice, and
 * never hides a failure. Holds the teaching-mode switch (remembered for the
 * tab) and, while it is on, the capricious network above the field. The
 * work area also holds the server view (docs/design.md, "Vue serveur"): a
 * column on the right from 1024 px, a dock under the thread from 640 to
 * 1023 px (collapsible by its title), and "Conversation / Server view" tabs
 * below 640 px. The panel's store runs only while the panel is visible.
 */
import { useId, useRef, useState } from 'react';

import { Banner, Button, Dialog, Icon } from '../../components/ui/index.ts';
import type { ConversationMessage } from '../../features/conversation/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import type { TabIdentity } from '../../features/keystore/index.ts';
import {
  CapriciousPanel,
  readPedagogy,
  storePedagogy,
  type HeldMessage,
} from '../../features/pedagogy/index.ts';
import { ServerViewPanel } from '../../features/server-view/ServerViewPanel.tsx';
import { QUERY_FROM_SMALL, QUERY_FROM_WIDE, useMediaQuery } from '../chrome/useMediaQuery.ts';
import { navigate } from '../routing/router.ts';
import { HOME_PATH } from '../routing/routes.ts';
import { useStrings } from '../strings.ts';
import { ConnectionAnnouncer, ConnectionBanner } from './ConnectionStatus.tsx';
import { Composer, EMPTY_DRAFT, type ComposerDraft } from './Composer.tsx';
import type { EngineHost, EngineSnapshot } from './engine-host.ts';
import { MessageThread, messageKey } from './MessageThread.tsx';
import { RoomHeader } from './RoomHeader.tsx';
import { conversationWith, isDisplayableTime } from './room-view.ts';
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
 * Keys of the disclosures to open when the teaching mode is switched on:
 * the latest message and the session opening, if any.
 *
 * @param messages - Entries of the conversation shown.
 * @returns The keys, as `MessageThread` expects them.
 */
function tracesToOpen(messages: readonly ConversationMessage[]): ReadonlySet<string> {
  const keys = new Set<string>();
  const last = messages.at(-1);
  if (last !== undefined) {
    keys.add(messageKey(last));
  }
  const opening = messages.find((message) => message.trace.keyAgreement !== null);
  if (opening !== undefined) {
    keys.add(`session/${messageKey(opening)}`);
  }
  return keys;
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
  const allStrings = useStrings();
  const strings = allStrings.room;
  const number = new Intl.NumberFormat(useLanguage().language);
  const [leaveOpen, setLeaveOpen] = useState(false);
  // A Map, not an object: a pseudo may be `constructor` or `__proto__`.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ComposerDraft>>(() => new Map());
  const [pedagogy, setPedagogy] = useState(() => readPedagogy());
  const [openTraces, setOpenTraces] = useState<ReadonlySet<string>>(() => new Set());
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fromSmall = useMediaQuery(QUERY_FROM_SMALL, true);
  const fromWide = useMediaQuery(QUERY_FROM_WIDE, true);
  const [mobileTab, setMobileTab] = useState<'conversation' | 'server'>('conversation');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const tabsId = useId();
  const timeFormat = new Intl.DateTimeFormat(useLanguage().language, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const showConversationPane = fromSmall || mobileTab === 'conversation';
  const showServerPane = fromSmall || mobileTab === 'server';

  const { state, peer, leave: leaveState } = snapshot;
  const messages =
    peer === null || state === null ? [] : (conversationWith(state, peer.pseudo)?.messages ?? []);
  const capricious = state?.capriciousNetwork ?? { enabled: false, held: [] };
  const held: HeldMessage[] = capricious.held.map((entry) => {
    const conversation = state === null ? undefined : conversationWith(state, entry.peer);
    const message = conversation?.messages.find(
      (candidate) => candidate.direction === 'sent' && candidate.id === entry.messageId,
    );
    return { messageId: entry.messageId, peer: entry.peer, text: message?.text ?? '' };
  });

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

  /**
   * Switches the teaching mode, remembers it for the tab, and opens the
   * latest trace on activation. Switching it off stops retaining envelopes,
   * which releases those still held, oldest first.
   *
   * @param on - New state of the mode.
   */
  function changePedagogy(on: boolean): void {
    setPedagogy(on);
    storePedagogy(on);
    if (on) {
      setOpenTraces(tracesToOpen(messages));
    } else if (capricious.enabled || capricious.held.length > 0) {
      host.setCapriciousNetwork(false);
    }
  }

  /**
   * Runs an action on a held envelope. A failure (the envelope was already
   * released, the engine closed) leaves the list as the engine publishes it
   * and is logged for the developer.
   *
   * @param action - What to do with the envelope.
   */
  function onHeld(action: () => unknown): void {
    try {
      const result = action();
      if (result instanceof Promise) {
        result.catch((error: unknown) => {
          console.warn('A held envelope could not be dropped.', error);
        });
      }
    } catch (error) {
      console.warn('A held envelope could not be released.', error);
    }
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
        connected={state?.connection.status === 'online'}
        pedagogy={pedagogy}
        onPedagogyChange={changePedagogy}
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
      <div className="room-screen__work room-screen__work--with-relay">
        {fromSmall ? null : (
          <div className="room-tabs" role="tablist" aria-label={strings.tabs.label}>
            {(['conversation', 'server'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`${tabsId}-${tab}`}
                className="room-tabs__tab"
                aria-selected={mobileTab === tab}
                aria-controls={`${tabsId}-${tab}-panel`}
                onClick={() => {
                  setMobileTab(tab);
                }}
              >
                {tab === 'server' ? <Icon name="server" /> : null}
                {strings.tabs[tab]}
              </button>
            ))}
          </div>
        )}
        <main
          className="room-screen__room"
          hidden={!showConversationPane}
          id={`${tabsId}-conversation-panel`}
        >
          <h1 className="visually-hidden">
            {peer === null ? strings.headingAlone : strings.heading(peer.pseudo)}
          </h1>
          <ConnectionAnnouncer connection={state?.connection ?? null} />
          <MessageThread
            key={`thread/${peer?.pseudo ?? ''}`}
            roomId={identity.roomId}
            peer={peer}
            messages={messages}
            self={identity.pseudo}
            pedagogy={pedagogy}
            openTraces={openTraces}
          />
          {pedagogy || held.length > 0 ? (
            <CapriciousPanel
              enabled={capricious.enabled}
              held={held}
              onToggle={(enabled) => {
                onHeld(() => {
                  host.setCapriciousNetwork(enabled);
                });
              }}
              onRelease={(messageId) => {
                onHeld(() => {
                  host.releaseHeldEnvelope(messageId);
                });
              }}
              onDrop={(messageId) => {
                onHeld(() => host.dropHeldEnvelope(messageId));
              }}
              formatNumber={(value) => number.format(value)}
              strings={allStrings.pedagogy}
            />
          ) : null}
          <Composer
            peer={peer?.pseudo ?? null}
            onSend={host.sendMessage}
            draft={(peer === null ? undefined : drafts.get(peer.pseudo)) ?? EMPTY_DRAFT}
            onDraftChange={changeDraft}
            fieldRef={fieldRef}
          />
        </main>
        {showServerPane ? (
          <ServerViewPanel
            id={`${tabsId}-server-panel`}
            store={snapshot.serverView}
            roomId={identity.roomId}
            collapsible={fromSmall && !fromWide}
            collapsed={fromSmall && !fromWide && dockCollapsed}
            onToggle={() => {
              setDockCollapsed((current) => !current);
            }}
            formatTime={(timestamp) =>
              isDisplayableTime(timestamp)
                ? timeFormat.format(timestamp)
                : allStrings.room.message.unknownTime
            }
            formatNumber={(value) => number.format(value)}
            strings={allStrings.serverView}
          />
        ) : null}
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
