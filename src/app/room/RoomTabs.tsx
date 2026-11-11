/**
 * The "Conversation / Server view" tabs of the room screen below 640 px
 * (docs/design.md, `SegmentedTabs`), following the WAI-ARIA tabs pattern with
 * automatic activation.
 *
 * Exposes `RoomTabs`, its props, `RoomTab` and `ROOM_TABS`. Only the chosen
 * tab is in the Tab order (roving `tabindex`); the arrow keys, Home and End
 * move to another tab and choose it at once. Each tab names the panel it
 * controls; the screen keeps both panels in the DOM (the hidden one with
 * `hidden`), so every `aria-controls` points to an element. Styles in
 * conversation.css.
 */
import { useRef } from 'react';
import type { KeyboardEvent } from 'react';

import { Icon } from '../../components/ui/index.ts';

/** The two tabs, in their order on screen. */
export const ROOM_TABS = ['conversation', 'server'] as const;

/** One tab of the room screen. */
export type RoomTab = (typeof ROOM_TABS)[number];

/** Props of `RoomTabs`. */
export interface RoomTabsProps {
  /** Tab shown. */
  readonly selected: RoomTab;
  /** Called with the tab the visitor chose (click, Enter, Space, arrows, Home, End). */
  readonly onSelect: (tab: RoomTab) => void;
  /** Builds the identifier of a tab; the panel of `tab` is labelled by it. */
  readonly tabId: (tab: RoomTab) => string;
  /** Builds the identifier of the panel a tab controls. */
  readonly panelId: (tab: RoomTab) => string;
  /** Accessible name of the tab list. */
  readonly label: string;
  /** Visible name of each tab. */
  readonly names: Readonly<Record<RoomTab, string>>;
}

/**
 * Index of the tab a key moves to, from the tab that has the focus.
 *
 * @param key - `KeyboardEvent.key`.
 * @param from - Index of the focused tab.
 * @returns The index to move to, or `null` for a key the tabs do not use.
 */
function targetIndex(key: string, from: number): number | null {
  const last = ROOM_TABS.length - 1;
  switch (key) {
    case 'ArrowRight':
      return from === last ? 0 : from + 1;
    case 'ArrowLeft':
      return from === 0 ? last : from - 1;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

/**
 * Renders the tab list.
 *
 * @returns A `tablist` of two buttons.
 * @remarks Moves the focus to the tab chosen with the keyboard.
 */
export function RoomTabs({ selected, onSelect, tabId, panelId, label, names }: RoomTabsProps) {
  const buttons = useRef(new Map<RoomTab, HTMLButtonElement>());

  /**
   * Chooses and focuses the tab a navigation key leads to.
   *
   * @param event - Key pressed on a tab.
   * @param tab - Tab that has the focus.
   */
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: RoomTab): void {
    const index = targetIndex(event.key, ROOM_TABS.indexOf(tab));
    const next = index === null ? undefined : ROOM_TABS[index];
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    onSelect(next);
    buttons.current.get(next)?.focus();
  }

  return (
    <div className="room-tabs" role="tablist" aria-label={label}>
      {ROOM_TABS.map((tab) => (
        <button
          key={tab}
          ref={(element) => {
            if (element === null) {
              buttons.current.delete(tab);
            } else {
              buttons.current.set(tab, element);
            }
          }}
          type="button"
          role="tab"
          id={tabId(tab)}
          className="room-tabs__tab"
          aria-selected={selected === tab}
          aria-controls={panelId(tab)}
          tabIndex={selected === tab ? 0 : -1}
          onClick={() => {
            onSelect(tab);
          }}
          onKeyDown={(event) => {
            handleKeyDown(event, tab);
          }}
        >
          {tab === 'server' ? <Icon name="server" /> : null}
          {names[tab]}
        </button>
      ))}
    </div>
  );
}
