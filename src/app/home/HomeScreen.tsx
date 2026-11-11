/**
 * Home page (`/`): the promise, the long warning, and the one action of the
 * demo, "Create a room", with the way to play it in two tabs.
 *
 * Exposes `HomeScreen` and `startNewRoom`. Creating a room only draws a new
 * identifier and opens its address: nothing is sent anywhere until the
 * visitor picks a pseudo on the room entry screen.
 */
import { Button } from '../../components/ui/index.ts';
import { navigate } from '../routing/router.ts';
import { createRoomId, roomPath } from '../routing/routes.ts';
import { useStrings } from '../strings.ts';
import { HomeLayout } from './HomeLayout.tsx';

/**
 * Opens a new room: a fresh 128-bit identifier, marked as just created so the
 * entry screen greets its creator with "Room created".
 *
 * @remarks Adds a history entry; the back button returns to the previous page.
 */
export function startNewRoom(): void {
  navigate(roomPath(createRoomId()), { state: { roomCreated: true } });
}

/**
 * Renders the home page.
 *
 * @returns The home layout with the create action.
 */
export function HomeScreen() {
  const strings = useStrings();
  return (
    <HomeLayout>
      <div className="step">
        <Button variant="primary" block onClick={startNewRoom}>
          {strings.home.create}
        </Button>
        <p className="step__help">{strings.home.howTo}</p>
      </div>
    </HomeLayout>
  );
}
