/**
 * The native disclosure every trace of the teaching mode uses: a summary
 * line in amber with a key icon and a chevron, and a sunken body with an
 * amber left rule.
 *
 * Exposes `TraceDetails` and its props. It owns its open state from the
 * moment it is shown, so a trace marked "open at activation" opens when the
 * teaching mode is switched on, and the visitor's later choice is kept.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Icon } from '../../components/ui/index.ts';

/** Props of `TraceDetails`. */
export interface TraceDetailsProps {
  /** Text of the summary line. */
  readonly summary: string;
  /** Whether the disclosure starts open. */
  readonly defaultOpen: boolean;
  /** Centres the summary (session opening) instead of following the message. */
  readonly centered?: boolean;
  /** Body of the disclosure. */
  readonly children: ReactNode;
}

/**
 * Renders the `<details>` element.
 *
 * @returns The disclosure.
 */
export function TraceDetails({
  summary,
  defaultOpen,
  centered = false,
  children,
}: TraceDetailsProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className={`trace${centered ? ' trace--centered' : ''}`}
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="trace__summary">
        <Icon name="key" />
        {summary}
        <Icon name="chevron" className="trace__chevron" />
      </summary>
      <div className="trace__body">{children}</div>
    </details>
  );
}
