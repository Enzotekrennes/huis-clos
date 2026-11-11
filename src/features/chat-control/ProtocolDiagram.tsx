/**
 * Diagram of the Chat Control page: where the message exists in clear in
 * the application of the demo, what the relay sees, and where client-side
 * scanning would fit (before encryption on the sender's device, or after
 * decryption on the recipient's).
 *
 * Exposes `ProtocolDiagram` and its props. Inline SVG with real, translated
 * text; drawn twice, horizontal from 768 px and vertical below, the hidden
 * one being out of the accessibility tree (`display: none`). Each drawing is
 * an image named by its `<title>` and described by its `<desc>`; a long
 * description and the legend follow in HTML text. No inline style: colours,
 * strokes and type sizes come from classes in chat-control.css, so a strict
 * content security policy applies.
 */
import { useId } from 'react';

import type { DiagramStrings } from './content.ts';

/** Kind of a box, which sets its colours. */
type NodeKind = 'step' | 'clear' | 'scan' | 'crypto';

/** A box of the diagram, in user units of its `viewBox`. */
interface DiagramNode {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly kind: NodeKind;
  readonly lines: readonly string[];
}

/** An arrow from one point to another. */
interface Arrow {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  /** Dashed: the envelope travelling over the network. */
  readonly dashed?: boolean;
}

/** A device or the relay, with its title. */
interface Frame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly kind: 'device' | 'relay';
  readonly title: string;
  readonly subtitle: string;
}

/** Everything one layout draws. */
interface Layout {
  readonly width: number;
  readonly height: number;
  readonly frames: readonly Frame[];
  readonly nodes: readonly DiagramNode[];
  readonly arrows: readonly Arrow[];
  /** Monospace lines of the relay, at their baseline. */
  readonly relayLines: readonly { readonly x: number; readonly y: number; readonly text: string }[];
}

/** Inner padding of a box, in user units. */
const PAD = 14;

/** Height of one line of label, in user units. */
const LINE = 18;

/**
 * The boxes of a device, top to bottom, at a given place.
 *
 * @param x - Left edge of the boxes.
 * @param top - Top of the first box.
 * @param w - Width of the boxes.
 * @param order - Content of each box, in drawing order.
 * @param upward - Whether the arrows point up (the recipient's column, read
 *   from the bottom, where the message arrives).
 * @returns The boxes and the arrows between them, pointing down or up.
 */
function column(
  x: number,
  top: number,
  w: number,
  order: readonly { readonly kind: NodeKind; readonly lines: readonly string[] }[],
  upward: boolean,
): { nodes: DiagramNode[]; arrows: Arrow[] } {
  const GAP = 24;
  const nodes: DiagramNode[] = [];
  let y = top;
  for (const item of order) {
    const h = PAD + item.lines.length * LINE + PAD / 2;
    nodes.push({ x, y, w, h, kind: item.kind, lines: item.lines });
    y += h + GAP;
  }
  const arrows: Arrow[] = [];
  const middle = x + w / 2;
  for (let index = 0; index + 1 < nodes.length; index += 1) {
    const above = nodes[index];
    const below = nodes[index + 1];
    if (above === undefined || below === undefined) {
      continue;
    }
    const start: [number, number] = [middle, above.y + above.h];
    const end: [number, number] = [middle, below.y];
    arrows.push(upward ? { from: end, to: start } : { from: start, to: end });
  }
  return { nodes, arrows };
}

/**
 * Horizontal layout, from 768 px: Alice, relay, Bob side by side.
 *
 * @param strings - Labels.
 * @returns The layout.
 */
function wideLayout(strings: DiagramStrings): Layout {
  const alice = column(
    20,
    72,
    260,
    [
      { kind: 'step', lines: [strings.typing] },
      { kind: 'clear', lines: [strings.plaintext] },
      { kind: 'scan', lines: strings.scanBefore },
      { kind: 'crypto', lines: strings.encryption },
    ],
    false,
  );
  const bob = column(
    680,
    72,
    260,
    [
      { kind: 'step', lines: [strings.display] },
      { kind: 'clear', lines: [strings.plaintext] },
      { kind: 'scan', lines: strings.scanAfter },
      { kind: 'crypto', lines: strings.decryption },
    ],
    true,
  );
  const encryption = alice.nodes.at(-1);
  const decryption = bob.nodes.at(-1);
  const wireY = encryption === undefined ? 300 : encryption.y + encryption.h / 2;
  const bottom = Math.max(encryption?.y ?? 0, decryption?.y ?? 0) + (encryption?.h ?? 0) + 20;
  return {
    width: 960,
    height: bottom,
    frames: [
      { x: 0, y: 0, w: 300, h: bottom, kind: 'device', ...strings.alice },
      { x: 340, y: 40, w: 280, h: bottom - 80, kind: 'relay', ...strings.relay },
      { x: 660, y: 0, w: 300, h: bottom, kind: 'device', ...strings.bob },
    ],
    nodes: [...alice.nodes, ...bob.nodes],
    arrows: [
      ...alice.arrows,
      ...bob.arrows,
      { from: [280, wireY], to: [340, wireY], dashed: true },
      { from: [620, wireY], to: [680, wireY], dashed: true },
    ],
    relayLines: relayLines(strings, 360, 128),
  };
}

/**
 * Vertical layout, below 768 px: Alice, then the relay, then Bob.
 *
 * @param strings - Labels.
 * @returns The layout.
 */
function narrowLayout(strings: DiagramStrings): Layout {
  const alice = column(
    20,
    72,
    320,
    [
      { kind: 'step', lines: [strings.typing] },
      { kind: 'clear', lines: [strings.plaintext] },
      { kind: 'scan', lines: strings.scanBefore },
      { kind: 'crypto', lines: strings.encryption },
    ],
    false,
  );
  const aliceBottom = (alice.nodes.at(-1)?.y ?? 0) + (alice.nodes.at(-1)?.h ?? 0) + 20;
  const relayTop = aliceBottom + 40;
  const relayHeight = 220;
  const bobTop = relayTop + relayHeight + 40;
  const bob = column(
    20,
    bobTop + 72,
    320,
    [
      { kind: 'crypto', lines: strings.decryption },
      { kind: 'scan', lines: strings.scanAfter },
      { kind: 'clear', lines: [strings.plaintext] },
      { kind: 'step', lines: [strings.display] },
    ],
    false,
  );
  const bobBottom = (bob.nodes.at(-1)?.y ?? 0) + (bob.nodes.at(-1)?.h ?? 0) + 20;
  return {
    width: 360,
    height: bobBottom,
    frames: [
      { x: 0, y: 0, w: 360, h: aliceBottom, kind: 'device', ...strings.alice },
      { x: 30, y: relayTop, w: 300, h: relayHeight, kind: 'relay', ...strings.relay },
      { x: 0, y: bobTop, w: 360, h: bobBottom - bobTop, kind: 'device', ...strings.bob },
    ],
    nodes: [...alice.nodes, ...bob.nodes],
    arrows: [
      ...alice.arrows,
      ...bob.arrows,
      { from: [180, aliceBottom], to: [180, relayTop], dashed: true },
      { from: [180, relayTop + relayHeight], to: [180, bobTop], dashed: true },
    ],
    relayLines: relayLines(strings, 50, relayTop + 88),
  };
}

/**
 * The monospace lines of the relay: envelopes, public keys, what it lacks.
 *
 * @param strings - Labels.
 * @param x - Left edge of the text.
 * @param top - Baseline of the first line.
 * @returns The lines with their baselines.
 */
function relayLines(
  strings: DiagramStrings,
  x: number,
  top: number,
): { x: number; y: number; text: string }[] {
  const groups = [strings.relay.envelopes, strings.relay.keys, strings.relay.nothing];
  const lines: { x: number; y: number; text: string }[] = [];
  let y = top;
  for (const group of groups) {
    for (const text of group) {
      lines.push({ x, y, text });
      y += LINE;
    }
    y += LINE;
  }
  return lines;
}

/** Props of `Drawing`. */
interface DrawingProps {
  /** What to draw. */
  readonly layout: Layout;
  /** Labels (name and description of the image). */
  readonly strings: DiagramStrings;
  /** Prefix of the element identifiers, unique on the page. */
  readonly idPrefix: string;
  /** Class that shows the drawing at its widths only. */
  readonly className: string;
}

/**
 * One SVG drawing of the diagram.
 *
 * @returns An `<svg role="img">` named by its title and described by its desc.
 */
function Drawing({ layout, strings, idPrefix, className }: DrawingProps) {
  const titleId = `${idPrefix}-title`;
  const descId = `${idPrefix}-desc`;
  const hatchId = `${idPrefix}-hatch`;
  const arrowId = `${idPrefix}-arrow`;
  return (
    <svg
      className={`pd ${className}`}
      viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
      role="img"
      aria-labelledby={titleId}
      aria-describedby={descId}
    >
      <title id={titleId}>{strings.title}</title>
      <desc id={descId}>{strings.summary}</desc>
      <defs>
        <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse">
          <path className="pd__hatch" d="M-1 7 L7 -1" />
        </pattern>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="8"
          markerHeight="8"
          orient="auto-start-reverse"
        >
          <path className="pd__arrowhead" d="M0 0 L10 5 L0 10 z" />
        </marker>
      </defs>
      {layout.frames.map((frame) => (
        <g key={frame.title}>
          <rect
            className={`pd__frame pd__frame--${frame.kind}`}
            x={frame.x + 1}
            y={frame.y + 1}
            width={frame.w - 2}
            height={frame.h - 2}
            rx="8"
          />
          <text className={`pd__title pd__title--${frame.kind}`} x={frame.x + 20} y={frame.y + 32}>
            {frame.title}
          </text>
          <text
            className={`pd__subtitle pd__subtitle--${frame.kind}`}
            x={frame.x + 20}
            y={frame.y + 52}
          >
            {frame.subtitle}
          </text>
        </g>
      ))}
      {layout.relayLines.map((line) => (
        <text key={`${line.text}/${String(line.y)}`} className="pd__mono" x={line.x} y={line.y}>
          {line.text}
        </text>
      ))}
      {layout.nodes.map((node) => (
        <g key={`${node.lines.join('/')}/${String(node.x)}/${String(node.y)}`}>
          <rect
            className={`pd__node pd__node--${node.kind}`}
            x={node.x}
            y={node.y}
            width={node.w}
            height={node.h}
            rx="4"
          />
          {node.kind === 'scan' ? (
            <rect
              className="pd__band"
              x={node.x + 1}
              y={node.y + 1}
              width="8"
              height={node.h - 2}
              fill={`url(#${hatchId})`}
            />
          ) : null}
          <text className={`pd__label pd__label--${node.kind}`}>
            {node.lines.map((line, index) => (
              <tspan
                // Lines of one label have no identity but their order.
                key={`${String(index)}/${line}`}
                x={node.x + PAD + (node.kind === 'scan' ? 8 : 0)}
                y={node.y + PAD + LINE * (index + 1) - 4}
                className={index === 0 ? undefined : 'pd__label-detail'}
              >
                {line}
              </tspan>
            ))}
          </text>
        </g>
      ))}
      {layout.arrows.map((arrow) => (
        <line
          key={`${String(arrow.from[0])}/${String(arrow.from[1])}/${String(arrow.to[0])}/${String(arrow.to[1])}`}
          className={`pd__arrow${arrow.dashed === true ? ' pd__arrow--wire' : ''}`}
          x1={arrow.from[0]}
          y1={arrow.from[1]}
          x2={arrow.to[0]}
          y2={arrow.to[1]}
          markerEnd={`url(#${arrowId})`}
        />
      ))}
    </svg>
  );
}

/** Props of `ProtocolDiagram`. */
export interface ProtocolDiagramProps {
  /** Labels in the page language. */
  readonly strings: DiagramStrings;
}

/**
 * Renders the diagram, its legend and its long description.
 *
 * @returns A `<figure>`.
 */
export function ProtocolDiagram({ strings }: ProtocolDiagramProps) {
  // `useId` gives ":r1:"; identifiers used in `url(#…)` keep letters and digits only.
  const idPrefix = `pd${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <figure className="pd-figure">
      <Drawing
        layout={wideLayout(strings)}
        strings={strings}
        idPrefix={`${idPrefix}w`}
        className="pd--wide"
      />
      <Drawing
        layout={narrowLayout(strings)}
        strings={strings}
        idPrefix={`${idPrefix}n`}
        className="pd--narrow"
      />
      <ul className="pd-legend">
        <li className="pd-legend__item pd-legend__item--device">{strings.legend.device}</li>
        <li className="pd-legend__item pd-legend__item--relay">{strings.legend.relay}</li>
        <li className="pd-legend__item pd-legend__item--scan">{strings.legend.scan}</li>
      </ul>
      <figcaption className="pd-figure__caption">{strings.longDescription}</figcaption>
    </figure>
  );
}
