/**
 * Permanent band of the intruder's tab, under the header: "You are the
 * intruder", and whose messages the malicious relay hands to this tab.
 *
 * Exposes `IntruderBand` and its props. Error colour, hatching and a 3 px
 * bottom rule mark the tab, and the words say it: the role never rests on
 * colour alone. Not a live region: it is there from the first render of the
 * tab. Styles in conversation.css.
 */
import { Icon } from '../../components/ui/index.ts';

/** Props of `IntruderBand`. */
export interface IntruderBandProps {
  /** Title ("You are the intruder"). */
  readonly title: string;
  /** What the role means for this tab, with the target named. */
  readonly text: string;
}

/**
 * Renders the band.
 *
 * @returns A `section` labelled by its title.
 */
export function IntruderBand({ title, text }: IntruderBandProps) {
  return (
    <section className="intruder-band" aria-label={title}>
      <Icon name="alert" className="intruder-band__icon" />
      <div>
        <p className="intruder-band__title">{title}</p>
        <p className="intruder-band__text">{text}</p>
      </div>
    </section>
  );
}
