/**
 * What the tab shows when the engine stopped for good and the room cannot be
 * used from here: room full, room expired, session taken over by another
 * tab, local storage refused, identity refused by the relay, or an engine
 * closed by this tab (a "leave the room" whose erasure failed, a stop) that
 * would otherwise leave a dead conversation on screen.
 *
 * Exposes `RoomExit` and its props. Each state says what happened and offers
 * a way out: back home, a new room, or another try in this tab when that can
 * work. A taken pseudo is not handled here: the entry form explains it.
 */
import { Button, buttonClassName } from '../../components/ui/index.ts';
import type { EngineCloseReason } from '../../features/conversation/index.ts';
import { StatusPage } from '../chrome/StatusPage.tsx';
import { startNewRoom } from '../home/HomeScreen.tsx';
import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';

/** Close reasons this screen explains. */
export type RoomExitReason = Extract<
  EngineCloseReason,
  {
    kind:
      | 'room-full'
      | 'room-expired'
      | 'session-replaced'
      | 'failed'
      | 'rejected'
      | 'left'
      | 'stopped';
  }
>;

/** Props of `RoomExit`. */
export interface RoomExitProps {
  /** Why the engine closed. */
  readonly reason: RoomExitReason;
  /** Pseudo of this tab, named in the "opened elsewhere" explanation. */
  readonly pseudo: string;
  /** Starts a new engine on the same identity in this tab. */
  readonly onRetry: () => void;
}

/**
 * Renders the explanation and its actions.
 *
 * @returns A status page.
 */
export function RoomExit({ reason, pseudo, onRetry }: RoomExitProps) {
  const strings = useStrings();
  const { exit } = strings;
  const homeLink = (
    <Link className={buttonClassName({ variant: 'secondary' })} to={HOME_PATH}>
      {exit.actions.home}
    </Link>
  );
  const newRoom = (
    <Button variant="primary" onClick={startNewRoom}>
      {exit.actions.newRoom}
    </Button>
  );

  switch (reason.kind) {
    case 'room-full':
      return (
        <StatusPage
          title={exit.roomFull.title}
          icon="alert"
          tone="warning"
          actions={
            <>
              {newRoom}
              {homeLink}
            </>
          }
        >
          <p>{exit.roomFull.text}</p>
        </StatusPage>
      );
    case 'room-expired':
      return (
        <StatusPage
          title={exit.roomExpired.title}
          icon="clock"
          tone="warning"
          actions={
            <>
              {newRoom}
              {homeLink}
            </>
          }
        >
          <p>{exit.roomExpired.text}</p>
        </StatusPage>
      );
    case 'session-replaced':
      return (
        <StatusPage
          title={exit.sessionReplaced.title}
          icon="info"
          actions={
            <>
              <Button variant="primary" icon="retry" onClick={onRetry}>
                {exit.actions.resume}
              </Button>
              {homeLink}
            </>
          }
        >
          <p>{exit.sessionReplaced.text(pseudo)}</p>
        </StatusPage>
      );
    case 'failed':
      return (
        <StatusPage
          title={exit.failed.title}
          icon="alert"
          tone="error"
          actions={
            <>
              <Button variant="primary" icon="retry" onClick={onRetry}>
                {exit.actions.retry}
              </Button>
              {homeLink}
            </>
          }
        >
          <p>{exit.failed.text}</p>
        </StatusPage>
      );
    case 'left':
    case 'stopped':
      return (
        <StatusPage
          title={strings.room.closed.title}
          icon="info"
          actions={
            <>
              <Button variant="primary" icon="retry" onClick={onRetry}>
                {exit.actions.resume}
              </Button>
              {homeLink}
            </>
          }
        >
          <p>{strings.room.closed.text}</p>
        </StatusPage>
      );
    case 'rejected':
      return (
        <StatusPage
          title={exit.rejected.title}
          icon="alert"
          tone="error"
          actions={
            <>
              {newRoom}
              {homeLink}
            </>
          }
        >
          <p>{exit.rejected.text(reason.code)}</p>
        </StatusPage>
      );
  }
}
