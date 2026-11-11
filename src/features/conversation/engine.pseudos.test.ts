/**
 * Integration tests of the conversation engine with pseudos that are also
 * names of `Object.prototype` properties (`constructor`, `__proto__`,
 * `toString`…), which the pseudo format allows: real engines register under
 * them, talk to each other and reload, and the published state never mixes
 * a pseudo up with a property every plain object inherits.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { createConversationEngine } from './engine.ts';
import {
  ROOM_ID,
  createRoom,
  lines,
  online,
  openAliceAndBob,
  settle,
  stopBuiltEngines,
  type Tab,
} from './testing/harness.ts';

afterEach(stopBuiltEngines);

/** Pseudos the format accepts and every plain object answers to. */
const INHERITED_NAMES = ['constructor', '__proto__', 'toString'];

/** More names a plain object inherits, none of them a participant below. */
const OTHER_INHERITED_NAMES = [
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__lookupSetter__',
];

/**
 * Lists the correspondents the published state has a conversation with.
 *
 * @param tab - Tab to read.
 * @returns The keys of `conversations`, sorted.
 */
function correspondents(tab: Tab): string[] {
  return Object.keys(tab.engine.getState().conversations).sort();
}

describe('pseudos named after Object.prototype properties', () => {
  it('register, open sessions, talk both ways and survive a reload', async () => {
    const room = createRoom();
    const tabs = new Map<string, Tab>();
    for (const pseudo of INHERITED_NAMES) {
      const tab = await room.open(pseudo);
      await online(tab);
      tabs.set(pseudo, tab);
    }
    await settle(...tabs.values());

    /**
     * Returns the tab of a participant.
     *
     * @param pseudo - Pseudo of the participant.
     * @returns Its current tab.
     * @throws {Error} When the participant has no tab.
     */
    const tabOf = (pseudo: string): Tab => {
      const tab = tabs.get(pseudo);
      if (tab === undefined) {
        throw new Error(`No tab for ${pseudo}`);
      }
      return tab;
    };

    // Everyone sees the two others, each as an ordinary entry.
    for (const pseudo of INHERITED_NAMES) {
      const others = INHERITED_NAMES.filter((name) => name !== pseudo).sort();
      const state = tabOf(pseudo).engine.getState();
      expect(state.participants.map((participant) => participant.pseudo)).toEqual(INHERITED_NAMES);
      expect(correspondents(tabOf(pseudo))).toEqual(others);
      for (const other of others) {
        expect(state.conversations[other]).toMatchObject({
          peer: other,
          hasSession: false,
          messages: [],
        });
      }
      // No conversation with oneself, even under an inherited name.
      expect(state.conversations[pseudo]).toBeUndefined();
    }

    // Each pair opens a session and exchanges in both directions.
    for (const [index, from] of INHERITED_NAMES.entries()) {
      for (const to of INHERITED_NAMES.slice(index + 1)) {
        await tabOf(from).engine.sendMessage(to, `de ${from} à ${to}`);
        await settle(...tabs.values());
        await tabOf(to).engine.sendMessage(from, `de ${to} à ${from}`);
        await settle(...tabs.values());
      }
    }

    /**
     * Checks the published state and the history of every participant.
     */
    const expectEveryConversation = (): void => {
      for (const [index, from] of INHERITED_NAMES.entries()) {
        for (const to of INHERITED_NAMES.slice(index + 1)) {
          expect(lines(tabOf(from), to)).toEqual([`> de ${from} à ${to}`, `< de ${to} à ${from}`]);
          expect(lines(tabOf(to), from)).toEqual([`< de ${from} à ${to}`, `> de ${to} à ${from}`]);
          expect(tabOf(from).engine.getState().conversations[to]).toMatchObject({
            peer: to,
            hasSession: true,
            sessionRole: 'initiator',
            peerIdentityKey: tabOf(to).engine.getLocalIdentityKey(),
          });
          expect(tabOf(from).engine.getPeerIdentityKey(to)).toEqual(
            tabOf(to).engine.getLocalIdentityKey(),
          );
        }
      }
      for (const pseudo of INHERITED_NAMES) {
        expect(correspondents(tabOf(pseudo))).toEqual(
          INHERITED_NAMES.filter((name) => name !== pseudo).sort(),
        );
        expect(tabOf(pseudo).events).toEqual([]);
      }
    };
    expectEveryConversation();
    expect(room.relay.queuedEnvelopes()).toEqual([]);

    // Every tab reloads: keys, sessions and history come back from the key store.
    for (const pseudo of INHERITED_NAMES) {
      const previous = tabOf(pseudo);
      await previous.engine.stop();
      const reloaded = await room.open(pseudo, { reload: previous });
      tabs.set(pseudo, reloaded);
      // Restored before the relay says who is in the room.
      expect(correspondents(reloaded)).toEqual(
        INHERITED_NAMES.filter((name) => name !== pseudo).sort(),
      );
      await online(reloaded);
    }
    await settle(...tabs.values());
    expectEveryConversation();

    // And the conversations go on after the reload.
    await tabOf('__proto__').engine.sendMessage('constructor', 'après le rechargement');
    await settle(...tabs.values());
    expect(lines(tabOf('constructor'), '__proto__').at(-1)).toBe('< après le rechargement');
  });

  it('are not conversations when nobody bears them: the lookup answers undefined', async () => {
    const room = createRoom();
    const { alice, bob } = await openAliceAndBob(room);
    await alice.engine.sendMessage('Bob', 'bonjour');
    await settle(alice, bob);

    const { conversations } = alice.engine.getState();
    for (const name of [...INHERITED_NAMES, ...OTHER_INHERITED_NAMES, 'Carol']) {
      expect(conversations[name]).toBeUndefined();
      expect(name in conversations).toBe(false);
    }
    expect(Object.keys(conversations)).toEqual(['Bob']);
    expect(conversations.Bob?.messages.map((message) => message.text)).toEqual(['bonjour']);

    // The same holds before the engine has loaded anything.
    const idle = createConversationEngine({
      identity: { roomId: ROOM_ID, pseudo: 'Dave' },
      locks: null,
    });
    for (const name of [...INHERITED_NAMES, ...OTHER_INHERITED_NAMES]) {
      expect(idle.getState().conversations[name]).toBeUndefined();
    }
  });
});
