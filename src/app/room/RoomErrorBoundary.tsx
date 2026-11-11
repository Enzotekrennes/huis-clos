/**
 * Safety net of the room screens: if anything in them throws while
 * rendering (a message the interface cannot display, a bug), the visitor gets
 * a page that explains it and offers the two ways out instead of a blank
 * page that would come back on every reload.
 *
 * Exposes `RoomErrorBoundary` and its props. The fallback offers "Back to
 * the home page" and, when an engine is running, "Leave the room and erase
 * my data", which erases whatever local data keeps breaking the screen.
 */
import { Component, useState } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

import { Button, buttonClassName } from '../../components/ui/index.ts';
import { StatusPage } from '../chrome/StatusPage.tsx';
import { navigate } from '../routing/router.ts';
import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';

/** Props of `RoomErrorBoundary`. */
export interface RoomErrorBoundaryProps {
  /** The room screen it protects. */
  readonly children: ReactNode;
  /**
   * Leaves the room through the running engine (erases keys, sessions and
   * history); `null` when no engine runs yet (entry form).
   */
  readonly onLeave: (() => Promise<void>) | null;
  /**
   * Value that identifies what is protected (the engine host): when it
   * changes, a previous failure is forgotten and the children render again.
   */
  readonly resetKey: unknown;
}

/** State of `RoomErrorBoundary`. */
interface RoomErrorBoundaryState {
  /** Whether a child threw while rendering. */
  readonly failed: boolean;
  /** `resetKey` the state belongs to. */
  readonly resetKey: unknown;
}

/**
 * Error boundary around the room screens. Class component: React only offers
 * error boundaries as classes.
 */
export class RoomErrorBoundary extends Component<RoomErrorBoundaryProps, RoomErrorBoundaryState> {
  override state: RoomErrorBoundaryState = { failed: false, resetKey: this.props.resetKey };

  /**
   * Switches to the fallback after a render error.
   *
   * @returns The state change.
   */
  static getDerivedStateFromError(): Partial<RoomErrorBoundaryState> {
    return { failed: true };
  }

  /**
   * Forgets a failure once the protected content changed (a new engine).
   *
   * @param props - New props.
   * @param state - Current state.
   * @returns The reset state, or `null` when nothing changed.
   */
  static getDerivedStateFromProps(
    props: RoomErrorBoundaryProps,
    state: RoomErrorBoundaryState,
  ): RoomErrorBoundaryState | null {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey };
  }

  /**
   * Logs the failure for the developer; no message text or key reaches the log.
   *
   * @param error - What was thrown.
   * @param info - Component stack.
   */
  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('The room screen failed to render.', error, info.componentStack);
  }

  /**
   * Renders the children, or the fallback after a failure.
   *
   * @returns The room screen or the fallback page.
   */
  override render(): ReactNode {
    return this.state.failed ? (
      <RoomCrashScreen onLeave={this.props.onLeave} />
    ) : (
      this.props.children
    );
  }
}

/** Props of `RoomCrashScreen`. */
interface RoomCrashScreenProps {
  /** Leaves the room, or `null` when no engine runs. */
  readonly onLeave: (() => Promise<void>) | null;
}

/**
 * Fallback page of the boundary, in the current language.
 *
 * @returns A status page with the ways out.
 */
function RoomCrashScreen({ onLeave }: RoomCrashScreenProps) {
  const strings = useStrings();
  const crash = strings.room.crash;
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  /** Erases the local data of the room through the engine, then goes home. */
  async function leave(): Promise<void> {
    if (onLeave === null) {
      return;
    }
    setLeaving(true);
    setFailed(false);
    try {
      await onLeave();
      navigate(HOME_PATH);
    } catch (error) {
      console.warn('Leaving the room from the error page failed; local data was kept.', error);
      setFailed(true);
      setLeaving(false);
    }
  }

  return (
    <StatusPage
      title={crash.title}
      icon="alert"
      tone="error"
      actions={
        <>
          <Link className={buttonClassName({ variant: 'primary' })} to={HOME_PATH}>
            {strings.exit.actions.home}
          </Link>
          {onLeave === null ? null : (
            <Button
              variant="danger"
              icon="exit"
              loading={leaving}
              onClick={() => {
                void leave();
              }}
            >
              {crash.leave}
            </Button>
          )}
        </>
      }
    >
      <p>{crash.text}</p>
      <p role="alert">{failed ? crash.failed : null}</p>
    </StatusPage>
  );
}
