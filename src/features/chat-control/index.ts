/**
 * Public API of the Chat Control page: the article, its diagram, the text
 * of each language and the sources.
 *
 * `CHAT_CONTROL_CONTENT` maps every interface language to its text: a
 * language without a complete `ChatControlContent` does not compile. Facts
 * come from `docs/chat-control-faits.md` only. The app imports from this
 * file only.
 *
 * @packageDocumentation
 */
import './chat-control.css';

import type { Language } from '../i18n/index.ts';
import type { ChatControlContent } from './content.ts';
import { CONTENT_EN } from './content.en.ts';
import { CONTENT_FR } from './content.fr.ts';

export { ChatControlArticle, type ChatControlArticleProps } from './ChatControlArticle.tsx';
export { ProtocolDiagram, type ProtocolDiagramProps } from './ProtocolDiagram.tsx';
export type { ChatControlContent, DiagramStrings, Inline, Section } from './content.ts';
export {
  FACTS_CHECKED_ON,
  SOURCES,
  type Source,
  type SourceKind,
  type SourceLanguage,
  type SourceNumber,
} from './sources.ts';

/** Text of the page in every interface language. */
export const CHAT_CONTROL_CONTENT: Readonly<Record<Language, ChatControlContent>> = {
  fr: CONTENT_FR,
  en: CONTENT_EN,
};
