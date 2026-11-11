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
 *
 * Identity verification (docs/design.md, "Vérification et intrus"): the
 * header status opens the safety number panel, a side panel above the server
 * view from 1024 px and a full-screen dialog below. A verified key that
 * changed raises an alert in the banners. The intruder of the room is
 * announced to the members; in the intruder's own tab a permanent band says
 * the role and every received message is tagged as intercepted.
 *
 * Key-theft simulation (docs/design.md, "Simulation de vol de clé"): an item
 * of the "More" menu, disabled with its reason while there is no session to
 * copy, a confirmation, then a banner with the counters and every message
 * marked with the attacker's verdict. The store's state is read at each
 * render and kept nowhere else.
 *
 * Connection outages (relay unreachable, attempts paused, daily quota) show
 * their banner with "Try again"; during a quota pause the field says that
 * sending is suspended until the relay resumes.
 */
import { useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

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
import { SafetyNumberPanel } from '../../features/verification/SafetyNumberPanel.tsx';
import { KeyTheftBanner } from '../../features/key-theft/KeyTheftBanner.tsx';
import { QUERY_FROM_SMALL, QUERY_FROM_WIDE, useMediaQuery } from '../chrome/useMediaQuery.ts';
import { navigate } from '../routing/router.ts';
import { HOME_PATH } from '../routing/routes.ts';
import type { AppStrings } from '../strings.fr.ts';
import { useStrings } from '../strings.ts';
import { ConnectionAnnouncer, ConnectionBanner, quotaResumeText } from './ConnectionStatus.tsx';
import { Composer, EMPTY_DRAFT, type ComposerDraft } from './Composer.tsx';
import type { EngineHost, EngineSnapshot } from './engine-host.ts';
import { IntruderBand } from './IntruderBand.tsx';
import { MessageThread, messageKey } from './MessageThread.tsx';
import { RoomHeader } from './RoomHeader.tsx';
import { RoomTabs, type RoomTab } from './RoomTabs.tsx';
import { conversationWith, isDisplayableTime } from './room-view.ts';
import { useKeyTheft } from './useKeyTheft.ts';
import { useVerification, type VerificationView } from './useVerification.ts';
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
   * Participant this tab impersonates when it plays the intruder, as chosen
   * at entry; `null` for a member, or for an intruder tab that lost it (it
   * then still shows its role, from the relay's presence).
   */
  readonly intruderTarget?: string | null;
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
  intruderTarget = null,
  onReopen,
}: ConversationScreenProps) {
  const allStrings = useStrings();
  const strings = allStrings.room;
  const number = new Intl.NumberFormat(useLanguage().language);
  const [leaveOpen, setLeaveOpen] = useState(false);
  // Intruders whose announcement the visitor hid for this tab; a Map-like
  // set, since a pseudo may be `constructor` or `__proto__`.
  const [hiddenIntruders, setHiddenIntruders] = useState<ReadonlySet<string>>(() => new Set());
  // A Map, not an object: a pseudo may be `constructor` or `__proto__`.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ComposerDraft>>(() => new Map());
  const [pedagogy, setPedagogy] = useState(() => readPedagogy());
  const [openTraces, setOpenTraces] = useState<ReadonlySet<string>>(() => new Set());
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const verificationRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fromSmall = useMediaQuery(QUERY_FROM_SMALL, true);
  const fromWide = useMediaQuery(QUERY_FROM_WIDE, true);
  const [mobileTab, setMobileTab] = useState<RoomTab>('conversation');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const tabsId = useId();
  const { language } = useLanguage();
  const minuteFormat = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' });
  const timeFormat = new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const showConversationPane = fromSmall || mobileTab === 'conversation';
  const showServerPane = fromSmall || mobileTab === 'server';
  const tabId = (tab: RoomTab) => `${tabsId}-${tab}`;
  const panelId = (tab: RoomTab) => `${tabsId}-${tab}-panel`;

  const { state, peer, leave: leaveState } = snapshot;
  const participants = state?.participants ?? [];
  const selfIsIntruder =
    intruderTarget !== null ||
    participants.some((candidate) => candidate.isSelf && candidate.role === 'intruder');
  const intruders = participants.filter(
    (candidate) => !candidate.isSelf && candidate.role === 'intruder',
  );
  const hiddenFromAlerts = new Set(intruders.map((intruder) => intruder.pseudo));
  const verification = useVerification(
    snapshot.verification,
    peer?.pseudo ?? null,
    hiddenFromAlerts,
  );
  const targetName = intruderTarget ?? strings.intruder.unknownTarget;
  const keyTheft = useKeyTheft(snapshot.keyTheft, peer?.pseudo ?? null);
  const theft = keyTheft.state.status === 'stolen' ? keyTheft.state : null;
  const [theftDialogOpen, setTheftDialogOpen] = useState(false);
  const theftReasonId = useId();
  const theftStrings = allStrings.keyTheft;
  const connection = state?.connection ?? null;
  const suspendedUntil =
    connection?.status === 'reconnecting' && connection.diagnosis === 'quota-exceeded'
      ? quotaResumeText(connection.resumesAt ?? null, language, strings.connection)
      : null;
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

  /**
   * Shows a correspondent's conversation and opens its safety number.
   *
   * @param pseudo - Correspondent.
   */
  function compareWith(pseudo: string): void {
    host.choosePeer(pseudo);
    verification.setOpen(true);
  }

  const verificationPanel =
    peer === null || verification.entry === undefined || verification.display === null ? null : (
      <SafetyNumberPanel
        entry={verification.entry}
        display={verification.display}
        pending={verification.pending}
        notice={verification.notice}
        onMarkVerified={verification.markVerified}
        onReportMismatch={verification.reportMismatch}
        onCompareAgain={verification.compareAgain}
        onUnverify={verification.unverify}
        onRetryLookUp={verification.retryLookUp}
        strings={allStrings.verification}
      />
    );
  const sidePanelOpen = fromWide && verification.open && verificationPanel !== null;
  const serverPanel = (
    <ServerViewPanel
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
      quotaResumesAt={suspendedUntil}
      strings={allStrings.serverView}
    />
  );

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
        verification={
          peer === null || verification.display === null
            ? null
            : {
                display: verification.display,
                label: allStrings.verification.status[verification.display],
                peer: peer.pseudo,
              }
        }
        onOpenVerification={() => {
          verification.setOpen(!verification.open || !fromWide);
        }}
        verificationRef={verificationRef}
        menuItems={
          theft === null ? (
            <>
              <button
                type="button"
                className="menu-item--danger"
                disabled={!keyTheft.canSteal}
                aria-describedby={keyTheft.canSteal ? undefined : theftReasonId}
                onClick={() => {
                  setTheftDialogOpen(true);
                }}
              >
                <Icon name="key" />
                {theftStrings.steal}
              </button>
              {keyTheft.canSteal ? null : (
                <p className="menu-note" id={theftReasonId}>
                  {peer === null
                    ? theftStrings.disabledNoPeer
                    : theftStrings.disabledReason(peer.pseudo)}
                </p>
              )}
            </>
          ) : (
            <button type="button" onClick={keyTheft.stop}>
              <Icon name="key" />
              {theftStrings.stop}
            </button>
          )
        }
      />
      {selfIsIntruder ? (
        <IntruderBand
          title={strings.intruder.bandTitle}
          text={strings.intruder.bandText(targetName)}
        />
      ) : null}
      <div className="room-screen__banners">
        <ConnectionBanner connection={connection} onRetry={host.reconnectNow} />
        {/* Each alert announces itself when it appears; no empty live region stays behind. */}
        {verification.keyChanged.map((changed) => (
          <Banner
            key={changed.peer}
            role="alert"
            tone="error"
            title={allStrings.verification.keyChanged.title(changed.peer)}
            actions={
              <Button
                variant="secondary"
                onClick={() => {
                  compareWith(changed.peer);
                }}
              >
                {allStrings.verification.keyChanged.compare}
              </Button>
            }
          >
            <p>{allStrings.verification.keyChanged.banner(changed.peer)}</p>
          </Banner>
        ))}
        {/* Always mounted, so a banner added inside is announced. */}
        <div role="status">
          {theft === null ? null : (
            <KeyTheftBanner
              peer={theft.peer}
              time={
                isDisplayableTime(theft.stolenAt)
                  ? minuteFormat.format(theft.stolenAt)
                  : strings.message.unknownTime
              }
              counts={theft.counts}
              otherConversationShown={peer?.pseudo !== theft.peer}
              onStop={keyTheft.stop}
              formatNumber={(value) => number.format(value)}
              strings={theftStrings}
            />
          )}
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
          {selfIsIntruder
            ? null
            : intruders
                .filter((intruder) => !hiddenIntruders.has(intruder.pseudo))
                .map((intruder) => (
                  <Banner
                    key={intruder.pseudo}
                    tone="warning"
                    icon="eye"
                    title={strings.intruder.presentTitle(intruder.pseudo)}
                    actions={
                      <>
                        {peer === null ? null : (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              verification.setOpen(true);
                            }}
                          >
                            {strings.intruder.compare}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setHiddenIntruders((current) => new Set(current).add(intruder.pseudo));
                          }}
                        >
                          {strings.intruder.hide}
                        </Button>
                      </>
                    }
                  >
                    <p>{strings.intruder.presentText}</p>
                  </Banner>
                ))}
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
      <div
        className={`room-screen__work room-screen__work--with-relay${
          sidePanelOpen ? ' room-screen__work--verifying' : ''
        }`}
      >
        {fromSmall ? null : (
          <RoomTabs
            selected={mobileTab}
            onSelect={setMobileTab}
            tabId={tabId}
            panelId={panelId}
            label={strings.tabs.label}
            names={{ conversation: strings.tabs.conversation, server: strings.tabs.server }}
          />
        )}
        <main className="room-screen__room" hidden={!showConversationPane}>
          <h1 className="visually-hidden">
            {peer === null ? strings.headingAlone : strings.heading(peer.pseudo)}
          </h1>
          <ConnectionAnnouncer connection={state?.connection ?? null} />
          {/* Below 640 px the tab panel sits inside the landmark, so the page keeps its main region. */}
          <div
            className="room-screen__pane"
            id={panelId('conversation')}
            role={fromSmall ? undefined : 'tabpanel'}
            aria-labelledby={fromSmall ? undefined : tabId('conversation')}
          >
            <MessageThread
              key={`thread/${peer?.pseudo ?? ''}`}
              roomId={identity.roomId}
              peer={peer}
              messages={messages}
              self={identity.pseudo}
              pedagogy={pedagogy}
              openTraces={openTraces}
              interceptedFor={selfIsIntruder ? targetName : null}
              theft={theft !== null && peer?.pseudo === theft.peer ? theft : null}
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
              suspendedUntil={suspendedUntil}
            />
          </div>
        </main>
        {sidePanelOpen && peer !== null ? (
          <VerificationSide
            title={allStrings.verification.title(peer.pseudo)}
            closeLabel={allStrings.verification.close}
            onClose={() => {
              verification.setOpen(false);
              verificationRef.current?.focus();
            }}
          >
            {verificationPanel}
          </VerificationSide>
        ) : null}
        {fromSmall ? (
          serverPanel
        ) : (
          // Below 640 px the tab panel always exists, so its tab controls an element;
          // the server view inside runs only while its tab is chosen.
          <div
            className="room-tabs__panel"
            id={panelId('server')}
            role="tabpanel"
            aria-labelledby={tabId('server')}
            hidden={!showServerPane}
          >
            {showServerPane ? serverPanel : null}
          </div>
        )}
      </div>
      <VerificationDialog
        open={!fromWide && verification.open && verificationPanel !== null}
        verification={verification}
        title={peer === null ? '' : allStrings.verification.title(peer.pseudo)}
        strings={allStrings}
        returnFocusRef={fromSmall ? verificationRef : menuToggleRef}
      >
        {fromWide ? null : verificationPanel}
      </VerificationDialog>
      <Dialog
        open={theftDialogOpen}
        onClose={() => {
          setTheftDialogOpen(false);
        }}
        title={theftStrings.dialog.title}
        returnFocusRef={menuToggleRef}
        actions={
          <>
            <Button
              onClick={() => {
                setTheftDialogOpen(false);
              }}
            >
              {theftStrings.dialog.cancel}
            </Button>
            <Button
              variant="danger"
              icon="key"
              disabled={!keyTheft.canSteal}
              onClick={() => {
                keyTheft.steal();
                setTheftDialogOpen(false);
              }}
            >
              {theftStrings.dialog.confirm}
            </Button>
          </>
        }
      >
        {(peer === null ? [] : theftStrings.dialog.body(peer.pseudo)).map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </Dialog>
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

/** Props of `VerificationSide`. */
interface VerificationSideProps {
  /** Title of the panel ("Safety number with Bob"). */
  readonly title: string;
  /** Label of the close button. */
  readonly closeLabel: string;
  /** Closes the panel. */
  readonly onClose: () => void;
  /** The panel content. */
  readonly children: ReactNode;
}

/**
 * Side panel of the safety number, from 1024 px: above the server view, in
 * the right column, so the thread keeps its width.
 *
 * @returns A complementary region labelled by its title.
 */
function VerificationSide({ title, closeLabel, onClose, children }: VerificationSideProps) {
  const titleId = useId();
  return (
    <aside className="verify-side" aria-labelledby={titleId}>
      <div className="verify-side__head">
        <h2 className="verify-side__title" id={titleId}>
          {title}
        </h2>
        <Button variant="ghost" onClick={onClose}>
          {closeLabel}
        </Button>
      </div>
      {children}
    </aside>
  );
}

/** Props of `VerificationDialog`. */
interface VerificationDialogProps {
  /** Whether the dialog is shown. */
  readonly open: boolean;
  /** Panel state, to close it. */
  readonly verification: VerificationView;
  /** Title of the dialog. */
  readonly title: string;
  /** Interface texts. */
  readonly strings: AppStrings;
  /** Control to focus once closed (the status button, or the menu button). */
  readonly returnFocusRef: RefObject<HTMLButtonElement | null>;
  /** The panel content. */
  readonly children: ReactNode;
}

/**
 * The safety number as a full-screen dialog, below 1024 px.
 *
 * @returns The dialog, in the DOM even when closed.
 */
function VerificationDialog({
  open,
  verification,
  title,
  strings,
  returnFocusRef,
  children,
}: VerificationDialogProps) {
  const close = () => {
    verification.setOpen(false);
  };
  return (
    <Dialog
      open={open}
      size="full"
      onClose={close}
      title={title}
      returnFocusRef={returnFocusRef}
      actions={<Button onClick={close}>{strings.verification.close}</Button>}
    >
      {children}
    </Dialog>
  );
}
