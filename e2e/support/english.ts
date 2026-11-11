/**
 * The English texts the specs look for on screen, written out as a visitor
 * reads them. They are copied here on purpose, not imported from the
 * application's dictionary: a spec that read the dictionary could not notice
 * a dictionary that was wrong.
 *
 * Exposes `EN`. Plain data.
 */

/** English labels and titles used by the specs. */
export const EN = {
  titles: {
    home: 'Huis clos',
    room: 'Room · Huis clos',
    chatControl: 'Chat Control and end-to-end encryption · Huis clos',
    invalidRoom: 'Invalid room link · Huis clos',
    notFound: 'Page not found · Huis clos',
  },
  chatControlTitle: 'Chat Control and end-to-end encryption',
  roomFullTitle: 'Room full',
  teachingMode: 'Teaching mode',
  holdMessages: 'Hold my messages',
  moreOptions: 'More options',
  leaveRoom: 'Leave the room',
  intruderCard: 'Intruder',
  online: 'Connected to the relay.',
  verification: {
    theyDiffer: 'They differ',
    compareAgain: 'Compare again',
    markVerified: 'Identical: mark as verified',
    mismatchTitle: 'The two numbers differ',
    verified: 'Verified',
    close: 'Close',
  },
  keyTheft: {
    steal: 'Simulate a key theft',
    confirm: 'Copy the state and simulate',
    stop: 'End the theft simulation',
  },
  connection: {
    quotaTitle: 'Free daily limit reached',
    retryNow: 'Try again now',
    reconnectingTitle: 'Connection to the relay lost',
    unreachable: 'The relay is unreachable.',
    retry: 'Try again',
    paused: 'Automatic attempts have stopped.',
  },
} as const;
