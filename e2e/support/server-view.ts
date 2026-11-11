/**
 * Reading of the "Server view" panel as a visitor sees it, to compare with
 * what an independent client reads from the relay.
 *
 * Exposes `readServerView`, `serverPanel` and the types of what it returns.
 * Everything comes from the rendered page; nothing reaches into the
 * application's memory.
 */
import type { Locator, Page } from '@playwright/test';

/** One participant row of the panel. */
export interface PanelParticipant {
  /** Pseudo shown. */
  readonly pseudo: string;
  /** Role tag shown beside the pseudo ("intrus"), `null` for a member. */
  readonly role: string | null;
  /** Identity public key, base64url, as displayed. */
  readonly identityKey: string;
  /** Label of the signed prekey ("pré-clé signée n°1"). */
  readonly signedPrekeyLabel: string;
  /** Signed prekey public key, base64url, as displayed. */
  readonly signedPrekeyKey: string;
  /** Stock label ("10 clés à usage unique en réserve"). */
  readonly stockLabel: string;
}

/** One pending envelope row of the panel. */
export interface PanelEnvelope {
  /** Four first characters of the identifier, with the leading `#`. */
  readonly shortId: string;
  /** "Alice › Bob". */
  readonly route: string;
  /** Time shown. */
  readonly time: string;
  /** Size label ("79 o"). */
  readonly size: string;
  /** Preview of the opaque payload, as displayed (with the trailing ellipsis when cut). */
  readonly preview: string;
  /** The note about a cut preview, `null` when the preview is whole. */
  readonly note: string | null;
}

/** What the panel displays. */
export interface PanelRead {
  /** Title line, room label included. */
  readonly title: string;
  /** Sentence under the title. */
  readonly subtitle: string;
  /** Status or error text of the panel, `null` when none. */
  readonly status: string | null;
  /** Whether a "Réessayer" / "Try again" button is shown. */
  readonly canRetry: boolean;
  /** The malicious mode line, `null` when absent. */
  readonly malicious: string | null;
  /** Participant rows. */
  readonly participants: PanelParticipant[];
  /** Heading of the envelope section ("Enveloppes en attente (1)"). */
  readonly envelopesHeading: string;
  /** Pending envelope rows. */
  readonly envelopes: PanelEnvelope[];
  /** Text shown when no envelope is pending, `null` otherwise. */
  readonly envelopesEmpty: string | null;
  /** Journal lines, newest first as displayed. */
  readonly journal: { time: string; text: string }[];
  /** Text shown when the journal is empty, `null` otherwise. */
  readonly journalEmpty: string | null;
  /** Whole text of the panel. */
  readonly text: string;
  /** Whole HTML of the panel. */
  readonly html: string;
}

/**
 * Locates the server view panel.
 *
 * @param page - Tab showing a conversation.
 * @returns The panel's landmark.
 */
export function serverPanel(page: Page): Locator {
  return page.locator('aside.relay');
}

/**
 * Reads the panel.
 *
 * @param page - Tab showing a conversation, with the panel on screen.
 * @returns What the panel displays.
 */
export async function readServerView(page: Page): Promise<PanelRead> {
  return serverPanel(page).evaluate((panel) => {
    const clean = (text: string | null | undefined): string =>
      (text ?? '').replace(/\s+/g, ' ').trim();
    const sections = Array.from(panel.querySelectorAll('section.relay__section'));
    const participantsSection = sections[0];
    const envelopesSection = sections[1];
    const participants = Array.from(participantsSection?.querySelectorAll('.relay__row') ?? []).map(
      (row) => {
        const fields = Array.from(row.querySelectorAll(':scope > .relay__field'));
        const values = Array.from(row.querySelectorAll(':scope > .relay__value'));
        const head = Array.from(fields[0]?.querySelectorAll('span') ?? []).map((node) =>
          clean(node.textContent),
        );
        const role = row.querySelector('.relay__role');
        return {
          pseudo: head[0] ?? '',
          role: role === null ? null : clean(role.textContent),
          identityKey: clean(values[0]?.textContent),
          signedPrekeyLabel: clean(fields[1]?.textContent),
          signedPrekeyKey: clean(values[1]?.textContent),
          stockLabel: clean(fields[2]?.textContent),
        };
      },
    );
    const envelopes = Array.from(
      envelopesSection?.querySelectorAll('.relay__row--pending') ?? [],
    ).map((row) => {
      const head = Array.from(row.querySelectorAll(':scope > .relay__field > span')).map((node) =>
        clean(node.textContent),
      );
      const note = row.querySelector(':scope > .relay__note');
      return {
        shortId: head[0] ?? '',
        route: head[1] ?? '',
        time: head[2] ?? '',
        size: head[3] ?? '',
        preview: clean(row.querySelector(':scope > .relay__value')?.textContent),
        note: note === null ? null : clean(note.textContent),
      };
    });
    const emptyOf = (section: Element | undefined): string | null => {
      const empty = section?.querySelector('.relay__empty');
      return empty === null || empty === undefined ? null : clean(empty.textContent);
    };
    const headings = Array.from(panel.querySelectorAll('h3.relay__overline')).map((node) =>
      clean(node.textContent),
    );
    const error = panel.querySelector('.relay__error');
    const statusLine = panel.querySelector('.relay__status');
    const malicious = panel.querySelector('.relay__malicious');
    return {
      title: clean(panel.querySelector('.relay__title')?.textContent),
      subtitle: clean(panel.querySelector('.relay__subtitle')?.textContent),
      status:
        error !== null
          ? clean(error.querySelector('p')?.textContent)
          : statusLine === null
            ? null
            : clean(statusLine.textContent),
      canRetry: error?.querySelector('button') != null,
      malicious: malicious === null ? null : clean(malicious.textContent),
      participants,
      envelopesHeading: headings[1] ?? '',
      envelopes,
      envelopesEmpty: emptyOf(envelopesSection),
      journal: Array.from(panel.querySelectorAll('ol.relay__log > li')).map((item) => ({
        time: clean(item.querySelector('time')?.textContent),
        text: clean(item.querySelector('span')?.textContent),
      })),
      journalEmpty: (() => {
        const empties = Array.from(panel.querySelectorAll('.relay__empty')).map((node) =>
          clean(node.textContent),
        );
        return empties.find((text) => /trame|frame/i.test(text)) ?? null;
      })(),
      text: clean(panel.textContent),
      html: panel.innerHTML,
    };
  });
}
