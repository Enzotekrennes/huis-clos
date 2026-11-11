/**
 * Unit tests of the app addresses: route parsing and room identifiers.
 */
import { describe, expect, it } from 'vitest';

import { ROOM_ID_PATTERN } from '../../shared/limits.ts';
import { createRoomId, parseRoute, roomPath } from './routes.ts';

describe('parseRoute', () => {
  it.each([
    ['/', { name: 'home' }],
    ['/pourquoi-chat-control', { name: 'chat-control' }],
    ['/pourquoi-chat-control/', { name: 'chat-control' }],
    ['/donnees-et-confidentialite', { name: 'privacy' }],
    ['/donnees-et-confidentialite/', { name: 'privacy' }],
    ['/r/IeICPRuCyUkmLY-SatAD_Q', { name: 'room', roomId: 'IeICPRuCyUkmLY-SatAD_Q' }],
    ['/r/too-short', { name: 'invalid-room' }],
    ['/r/', { name: 'not-found' }],
    ['/r/IeICPRuCyUkmLY-SatAD_Q/extra', { name: 'invalid-room' }],
    ['/elsewhere', { name: 'not-found' }],
  ])('maps %j', (path, route) => {
    expect(parseRoute(path)).toEqual(route);
  });
});

describe('createRoomId', () => {
  it('draws distinct identifiers in the shared format', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createRoomId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(ROOM_ID_PATTERN);
      expect(parseRoute(roomPath(id))).toEqual({ name: 'room', roomId: id });
    }
  });
});
