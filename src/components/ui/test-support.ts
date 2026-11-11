/**
 * Test helpers of the generic components. For tests only.
 *
 * Exposes `installDialogStandIn`.
 */

/**
 * Gives jsdom's `<dialog>` the two methods it lacks (`showModal`, `close`),
 * toggling the `open` attribute as a browser would; focus trapping is not
 * simulated. Leaves a real implementation untouched.
 */
export function installDialogStandIn(): void {
  // Cast to optional members: the DOM types declare them, jsdom does not have them.
  const prototype = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  if (typeof prototype.showModal !== 'function') {
    prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  }
  if (typeof prototype.close !== 'function') {
    prototype.close = function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  }
}
