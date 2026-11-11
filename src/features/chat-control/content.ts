/**
 * Shape of the text of the Chat Control page, one object per language.
 *
 * Exposes the `ChatControlContent` interface and the types of its parts
 * (inline segments, blocks, sections, the diagram labels). Every language
 * must provide every field: a dictionary that misses one does not compile.
 * Facts come from `docs/chat-control-faits.md` only; a segment `{ cite }`
 * points to its sources by their number in that sheet, which is also their
 * number in the list at the end of the page.
 */
import type { SourceNumber } from './sources.ts';

/**
 * One piece of a paragraph: plain text, or the call of one or more sources
 * (rendered as superscript links to the list of sources).
 */
export type Inline = string | { readonly cite: readonly SourceNumber[] };

/** A block of a section. */
export type Block =
  /** A paragraph. */
  | { readonly kind: 'p'; readonly text: readonly Inline[] }
  /** A bulleted list, one item per entry. */
  | { readonly kind: 'list'; readonly items: readonly (readonly Inline[])[] }
  /** A sub-heading inside the section. */
  | { readonly kind: 'h3'; readonly text: string }
  /** The diagram of the application, with its long description. */
  | { readonly kind: 'diagram' }
  /** Dated positions, each attributed to its author. */
  | {
      readonly kind: 'positions';
      readonly groups: readonly {
        readonly heading: string;
        readonly items: readonly {
          readonly who: string;
          readonly date: string;
          readonly text: readonly Inline[];
        }[];
      }[];
    };

/** One section of the article, with its heading. */
export interface Section {
  /** Fragment identifier of the section, stable across languages. */
  readonly id: string;
  /** Heading, level 2. */
  readonly heading: string;
  /** Content, in reading order. */
  readonly blocks: readonly Block[];
}

/**
 * Labels of the diagram. Multi-line labels are given line by line, since
 * SVG text does not wrap; each line stays short enough for the narrow
 * (vertical) layout.
 */
export interface DiagramStrings {
  /** Accessible name of the diagram. */
  readonly title: string;
  /** Short accessible description, read with the name. */
  readonly summary: string;
  /** Long description in text, shown under the diagram. */
  readonly longDescription: string;
  readonly alice: { readonly title: string; readonly subtitle: string };
  readonly bob: { readonly title: string; readonly subtitle: string };
  readonly relay: {
    readonly title: string;
    readonly subtitle: string;
    readonly envelopes: readonly string[];
    readonly keys: readonly string[];
    readonly nothing: readonly string[];
  };
  readonly typing: string;
  readonly display: string;
  readonly plaintext: string;
  readonly encryption: readonly string[];
  readonly decryption: readonly string[];
  readonly scanBefore: readonly string[];
  readonly scanAfter: readonly string[];
  /** Legend entries. */
  readonly legend: {
    readonly device: string;
    readonly relay: string;
    readonly scan: string;
  };
}

/** Everything the page says in one language. */
export interface ChatControlContent {
  /** Small line above the title. */
  readonly kicker: string;
  /** Lead paragraph under the title. */
  readonly lede: readonly Inline[];
  /** "Facts checked on …" line. */
  readonly checked: string;
  /** Warning that the negotiations move on. */
  readonly evolving: string;
  /** Article sections, in order. */
  readonly sections: readonly Section[];
  /** Diagram labels. */
  readonly diagram: DiagramStrings;
  /** List of sources. */
  readonly sources: {
    readonly heading: string;
    readonly intro: string;
    /** Kind of each source, as the sheet classifies it. */
    readonly kinds: {
      readonly primary: string;
      readonly advocacy: string;
      readonly secondary: string;
    };
    /** For a source without a date: "undated, consulted on …". */
    readonly undated: (consulted: string) => string;
    /** Accessible name of a call: "source 7". */
    readonly callLabel: (number: string) => string;
    /** Accessible name of the link back from a source to the text. */
    readonly opensNewTab: string;
  };
  /** Links back to the demo, at the top and at the bottom. */
  readonly back: string;
  readonly tryDemo: string;
}
