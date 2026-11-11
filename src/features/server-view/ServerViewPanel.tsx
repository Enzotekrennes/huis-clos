/**
 * The "Server view" panel: what the relay stores and relays, read from its
 * own tables and events through a `ServerViewStore` (D9), in abridged form.
 * Nothing here is computed, reconstructed or simulated on the tab's side.
 * Not shown: the relay's internal identifiers (row order, the identifier
 * each sender gives its envelopes, the end of an envelope's own identifier),
 * the public values of the one-time prekeys (only their count), the
 * signature of the signed prekey, registration times, and the part of a
 * ciphertext beyond its preview. The network
 * address of a visitor is not in the relay's tables at all; the hosting
 * platform sees it.
 *
 * Exposes `ServerViewPanel`, its props and `ServerViewStrings`. Shows the
 * participants with their public keys and stock of one-time prekeys, the
 * pending envelopes (opaque previews), and the journal of relayed frames, all
 * in monospace on cold neutrals without the amber accent (docs/design.md,
 * "Vue serveur"). States: loading, empty, error (with "Try again" when it can
 * help), and a stale view kept on screen while a fresh one is awaited. While
 * the relay refuses the tab for its daily quota, the unreachable relay is
 * told with that reason and the time it resumes, as the room's banner says. The
 * snapshot's truncation (most recent envelopes only) and the cut previews are
 * said in words. The malicious mode, when the relay runs it, is shown as the
 * relay tells it. The store runs only while the panel's body is mounted.
 */
import { useCallback, useEffect, useId, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { Button, Icon } from '../../components/ui/index.ts';
import type { ServerViewEvent } from '../../shared/frames.ts';
import type { ServerViewStore } from './store.ts';
import type { ServerViewJournalEntry, ServerViewSnapshot, ServerViewState } from './types.ts';
import './ServerViewPanel.css';

/** Texts of the panel, in one language. Numbers and times arrive formatted. */
export interface ServerViewStrings {
  readonly title: string;
  /** One sentence under the title. */
  readonly subtitle: string;
  /** Short room label in the title line. */
  readonly room: (shortId: string) => string;
  /** Collapse and expand the dock (640 to 1023 px). */
  readonly collapse: string;
  readonly expand: string;
  readonly sections: {
    readonly participants: string;
    readonly envelopes: (total: string) => string;
    readonly journal: string;
  };
  readonly participant: {
    readonly identity: string;
    readonly signedPrekey: (id: string) => string;
    readonly oneTimeStock: (count: string) => string;
    /** Tag of a participant registered with the role `intruder`. */
    readonly intruder: string;
  };
  readonly envelope: {
    readonly size: (bytes: string) => string;
    /** Said after a cut preview. */
    readonly previewCut: (characters: string) => string;
    /** Said when the snapshot lists only the most recent envelopes. */
    readonly truncated: (shown: string, total: string) => string;
  };
  readonly empty: {
    readonly participants: string;
    readonly envelopes: string;
    readonly journal: string;
  };
  readonly loading: string;
  readonly stale: string;
  readonly errors: {
    readonly 'relay-unreachable': string;
    readonly 'relay-closed': string;
    readonly 'snapshot-timeout': string;
    /**
     * The relay is out of reach because its free daily quota is used up.
     *
     * @param resume - When it resumes, already formatted ("01:00, local time (00:00 UTC)").
     */
    readonly quota: (resume: string) => string;
    readonly retry: string;
  };
  /** The room is in its malicious mode: the intruder impersonates `target`. */
  readonly malicious: (target: string) => string;
  /** One journal line per event kind. */
  readonly events: {
    readonly participantRegistered: (pseudo: string, keys: string) => string;
    readonly intruderRegistered: (pseudo: string) => string;
    readonly prekeysAdded: (pseudo: string, count: string) => string;
    readonly bundleServed: (target: string, requester: string, prekeyId: string | null) => string;
    readonly bundleSubstituted: (intruder: string) => string;
    readonly identityServed: (target: string, requester: string) => string;
    readonly identitySubstituted: (intruder: string) => string;
    readonly impersonationStarted: (intruder: string, target: string) => string;
    readonly envelopeStored: (sender: string, recipient: string, bytes: string) => string;
    readonly envelopeDelivered: (recipient: string, id: string) => string;
    readonly envelopeRedirected: (addressedTo: string) => string;
    readonly envelopeAcknowledged: (recipient: string, id: string) => string;
    readonly connectionOpened: (pseudo: string, firstTime: boolean) => string;
    readonly connectionClosed: (pseudo: string) => string;
    readonly roomActivity: string;
    readonly roomPurged: string;
  };
}

/** Props of `ServerViewPanel`. */
export interface ServerViewPanelProps {
  /** Store of the tab's relay client; `null` while the engine has no client yet. */
  readonly store: ServerViewStore | null;
  /** Identifier of the room, shortened in the title line. */
  readonly roomId: string;
  /** Whether the title collapses the panel (dock between 640 and 1023 px). */
  readonly collapsible: boolean;
  /** Whether the panel is collapsed; a collapsed panel stops its store. */
  readonly collapsed: boolean;
  /** Called when the visitor collapses or expands the dock. */
  readonly onToggle: () => void;
  /** Formats a relay time (Unix milliseconds) as a local time with seconds. */
  readonly formatTime: (timestamp: number) => string;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /**
   * When the tab's connection waits for the end of the relay's daily quota:
   * the time it resumes, already formatted; `null` otherwise. The unreachable
   * relay is then explained by the quota, not as an ordinary outage.
   */
  readonly quotaResumesAt?: string | null;
  /** Texts of the panel. */
  readonly strings: ServerViewStrings;
}

/** Characters of the room identifier kept on each side of the short form. */
const ROOM_ID_SIDE = 4;

/** Characters of an envelope identifier kept in the journal and the rows. */
const ENVELOPE_ID_SHOWN = 4;

/**
 * Shortens a room identifier to its ends ("f90r…pzCA").
 *
 * @param roomId - Room identifier.
 * @returns The short form.
 */
function shortRoomId(roomId: string): string {
  return `${roomId.slice(0, ROOM_ID_SIDE)}…${roomId.slice(-ROOM_ID_SIDE)}`;
}

/**
 * Shortens an envelope identifier for display ("#d866").
 *
 * @param id - Envelope identifier (UUID).
 * @returns The short form.
 */
function shortEnvelopeId(id: string): string {
  return `#${id.slice(0, ENVELOPE_ID_SHOWN)}`;
}

/**
 * Renders the panel frame and, unless collapsed, its live body.
 *
 * @returns The `<aside>` landmark.
 */
export function ServerViewPanel({
  store,
  roomId,
  collapsible,
  collapsed,
  onToggle,
  formatTime,
  formatNumber,
  quotaResumesAt = null,
  strings,
}: ServerViewPanelProps) {
  const titleId = useId();
  const bodyId = useId();
  const heading = (
    <>
      <Icon name="server" />
      <span>{strings.title}</span>
    </>
  );
  return (
    <aside className={`relay${collapsed ? ' relay--collapsed' : ''}`} aria-labelledby={titleId}>
      <div className="relay__inner">
        <div className="relay__head">
          <h2 className="relay__title" id={titleId}>
            {collapsible ? (
              <button
                type="button"
                className="relay__toggle"
                aria-expanded={!collapsed}
                aria-controls={bodyId}
                title={collapsed ? strings.expand : strings.collapse}
                onClick={onToggle}
              >
                {heading}
                <Icon name="chevron" className="relay__chevron" />
              </button>
            ) : (
              heading
            )}
            <span className="relay__room">{strings.room(shortRoomId(roomId))}</span>
          </h2>
          <p className="relay__subtitle">{strings.subtitle}</p>
        </div>
        <div className="relay__body" id={bodyId} hidden={collapsed}>
          {collapsed ? null : store === null ? (
            <ServerViewLoading strings={strings} />
          ) : (
            <ServerViewBody
              store={store}
              quotaResumesAt={quotaResumesAt}
              formatTime={formatTime}
              formatNumber={formatNumber}
              strings={strings}
            />
          )}
        </div>
      </div>
    </aside>
  );
}

/** Props of the panel's parts. */
interface PartProps {
  /** Formats a relay time as a local time with seconds. */
  readonly formatTime: (timestamp: number) => string;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts of the panel. */
  readonly strings: ServerViewStrings;
}

/**
 * Placeholder while no view exists yet: three skeleton rows and a sentence.
 *
 * @returns The loading block.
 */
function ServerViewLoading({ strings }: Pick<PartProps, 'strings'>) {
  return (
    <div className="relay__loading">
      <p className="relay__status">{strings.loading}</p>
      <div className="relay__skeleton" aria-hidden="true" />
      <div className="relay__skeleton" aria-hidden="true" />
      <div className="relay__skeleton" aria-hidden="true" />
    </div>
  );
}

/**
 * The live part: subscribes the store while mounted and renders its state.
 *
 * @returns The panel body.
 * @remarks Starts the store on mount (`serverview.subscribe`) and stops it on
 *   unmount (`serverview.unsubscribe`).
 */
function ServerViewBody({
  store,
  quotaResumesAt,
  ...parts
}: PartProps & { readonly store: ServerViewStore; readonly quotaResumesAt: string | null }) {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getState = useCallback(() => store.getState(), [store]);
  const state = useSyncExternalStore(subscribe, getState);

  useEffect(() => {
    store.start();
    return () => {
      store.stop();
    };
  }, [store]);

  return (
    <ServerViewContent
      state={state}
      quotaResumesAt={quotaResumesAt}
      onRetry={() => {
        store.retry();
      }}
      {...parts}
    />
  );
}

/** Props of `ServerViewContent`. */
interface ServerViewContentProps extends PartProps {
  /** State of the store. */
  readonly state: ServerViewState;
  /** Formatted time the relay resumes after its daily quota; `null` outside a quota. */
  readonly quotaResumesAt: string | null;
  /** Asks the store for the view again. */
  readonly onRetry: () => void;
}

/**
 * Renders a store state: status line, then the snapshot and the journal.
 *
 * @returns The content.
 */
function ServerViewContent({ state, quotaResumesAt, onRetry, ...parts }: ServerViewContentProps) {
  const { strings } = parts;
  let status: ReactNode = null;
  if (state.status === 'error') {
    // A polite status, not an alert: the room header already announces a lost
    // relay, and a second alert would talk over the composer's own error.
    status = (
      <div className="relay__error" role="status">
        <p>
          <Icon name="alert" size="small" />
          <span>
            {state.reason === 'relay-unreachable' && quotaResumesAt !== null
              ? strings.errors.quota(quotaResumesAt)
              : strings.errors[state.reason]}
          </span>
        </p>
        {state.reason === 'relay-closed' ? null : (
          <Button icon="retry" onClick={onRetry}>
            {strings.errors.retry}
          </Button>
        )}
      </div>
    );
  }
  if (state.snapshot === null) {
    return (
      <>
        {status}
        {state.status === 'error' ? null : <ServerViewLoading strings={strings} />}
      </>
    );
  }
  return (
    <>
      {status}
      {state.status === 'ready' ? null : <p className="relay__status">{strings.stale}</p>}
      <SnapshotView snapshot={state.snapshot} journal={state.journal} {...parts} />
    </>
  );
}

/** Props of `SnapshotView`. */
interface SnapshotViewProps extends PartProps {
  /** What the relay's tables hold. */
  readonly snapshot: ServerViewSnapshot;
  /** Last relayed frames, oldest first. */
  readonly journal: readonly ServerViewJournalEntry[];
}

/**
 * Renders the three sections of the view.
 *
 * @returns The sections.
 */
function SnapshotView({ snapshot, journal, formatTime, formatNumber, strings }: SnapshotViewProps) {
  const target = snapshot.room.impersonationTarget ?? null;
  return (
    <>
      {target === null ? null : (
        <p className="relay__malicious">
          <Icon name="alert" size="small" />
          <span>{strings.malicious(target)}</span>
        </p>
      )}
      <div className="relay__sections">
        <section className="relay__section">
          <h3 className="relay__overline">{strings.sections.participants}</h3>
          {snapshot.participants.length === 0 ? (
            <p className="relay__empty">{strings.empty.participants}</p>
          ) : (
            snapshot.participants.map((participant) => (
              <div className="relay__row" key={participant.pseudo}>
                <span className="relay__field">
                  <span>{participant.pseudo}</span>
                  {participant.role === 'intruder' ? (
                    <span className="relay__role">{strings.participant.intruder}</span>
                  ) : null}
                  <span>{strings.participant.identity}</span>
                </span>
                <span className="relay__value">{participant.identityKey}</span>
                <span className="relay__field">
                  {strings.participant.signedPrekey(formatNumber(participant.signedPrekey.id))}
                </span>
                <span className="relay__value">{participant.signedPrekey.publicKey}</span>
                <span className="relay__field">
                  {strings.participant.oneTimeStock(formatNumber(participant.oneTimePrekeyCount))}
                </span>
              </div>
            ))
          )}
        </section>
        <section className="relay__section">
          <h3 className="relay__overline">
            {strings.sections.envelopes(formatNumber(snapshot.envelopeTotal))}
          </h3>
          {snapshot.envelopesTruncated ? (
            <p className="relay__note">
              {strings.envelope.truncated(
                formatNumber(snapshot.envelopes.length),
                formatNumber(snapshot.envelopeTotal),
              )}
            </p>
          ) : null}
          {snapshot.envelopes.length === 0 ? (
            <p className="relay__empty">{strings.empty.envelopes}</p>
          ) : (
            [...snapshot.envelopes].reverse().map((envelope) => (
              <div className="relay__row relay__row--pending" key={envelope.id}>
                <span className="relay__field">
                  <span>{shortEnvelopeId(envelope.id)}</span>
                  <span>
                    {envelope.sender} › {envelope.recipient}
                  </span>
                  <span>{formatTime(envelope.receivedAt)}</span>
                  <span>{strings.envelope.size(formatNumber(envelope.payloadBytes))}</span>
                </span>
                <span className="relay__value">
                  {envelope.payloadPreview}
                  {envelope.payloadTruncated ? '…' : null}
                </span>
                {envelope.payloadTruncated ? (
                  <span className="relay__note">
                    {strings.envelope.previewCut(formatNumber(envelope.payloadPreview.length))}
                  </span>
                ) : null}
              </div>
            ))
          )}
          <h3 className="relay__overline">{strings.sections.journal}</h3>
          {journal.length === 0 ? (
            <p className="relay__empty">{strings.empty.journal}</p>
          ) : (
            <ol className="relay__log">
              {[...journal].reverse().map((entry) => (
                <li key={entry.id}>
                  <time>{formatTime(entry.at)}</time>
                  <span>{describeEvent(entry.event, formatNumber, strings)}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </>
  );
}

/**
 * One journal line, as the relay told the event.
 *
 * @param event - Event of the relay.
 * @param formatNumber - Formats a number for the language.
 * @param strings - Texts of the panel.
 * @returns The line.
 */
function describeEvent(
  event: ServerViewEvent,
  formatNumber: (value: number) => string,
  strings: ServerViewStrings,
): string {
  const texts = strings.events;
  switch (event.kind) {
    case 'participant.registered':
      return event.participant.role === 'intruder'
        ? texts.intruderRegistered(event.participant.pseudo)
        : texts.participantRegistered(
            event.participant.pseudo,
            formatNumber(event.participant.oneTimePrekeyCount),
          );
    case 'prekeys.added':
      return texts.prekeysAdded(event.pseudo, formatNumber(event.oneTimePrekeyIds.length));
    case 'bundle.served': {
      const line = texts.bundleServed(
        event.target,
        event.requester,
        event.oneTimePrekeyId === null ? null : formatNumber(event.oneTimePrekeyId),
      );
      return event.substitutedBy === undefined
        ? line
        : `${line} ${texts.bundleSubstituted(event.substitutedBy)}`;
    }
    case 'identity.served': {
      const line = texts.identityServed(event.target, event.requester);
      return event.substitutedBy === undefined
        ? line
        : `${line} ${texts.identitySubstituted(event.substitutedBy)}`;
    }
    case 'impersonation.started':
      return texts.impersonationStarted(event.intruder, event.target);
    case 'envelope.stored':
      return texts.envelopeStored(
        event.envelope.sender,
        event.envelope.recipient,
        formatNumber(event.envelope.payloadBytes),
      );
    case 'envelope.delivered': {
      const line = texts.envelopeDelivered(event.recipient, shortEnvelopeId(event.id));
      return event.addressedTo === undefined
        ? line
        : `${line} ${texts.envelopeRedirected(event.addressedTo)}`;
    }
    case 'envelope.acknowledged':
      return texts.envelopeAcknowledged(event.recipient, shortEnvelopeId(event.id));
    case 'connection.opened':
      return texts.connectionOpened(event.pseudo, event.step === 'register');
    case 'connection.closed':
      return texts.connectionClosed(event.pseudo);
    case 'room.activity':
      return texts.roomActivity;
    case 'room.purged':
      return texts.roomPurged;
  }
}
