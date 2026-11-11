/**
 * Component tests of `Dialog`: opened and closed by its `open` prop, `Escape`
 * reported to the caller, and shown again when the browser closes it while
 * the caller still wants it open (Chrome does so on a second `Escape`).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { Dialog } from './Dialog.tsx';
import { installDialogStandIn } from './test-support.ts';

beforeAll(() => {
  installDialogStandIn();
});

/**
 * Renders a dialog with one action.
 *
 * @param open - Whether the caller wants it shown.
 * @param onClose - Called when the visitor dismisses it.
 * @returns The render result.
 */
function renderDialog(open: boolean, onClose: () => void) {
  return render(
    <Dialog open={open} onClose={onClose} title="Titre" actions={<button type="button">OK</button>}>
      <p>Explication</p>
    </Dialog>,
  );
}

describe('Dialog', () => {
  it('reports Escape to the caller without closing on its own', () => {
    const onClose = vi.fn();
    renderDialog(true, onClose);
    const dialog = screen.getByRole('dialog', { name: 'Titre' });

    const cancel = new Event('cancel', { cancelable: true });
    fireEvent(dialog, cancel);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog).toHaveAttribute('open');
  });

  it('shows itself again when the browser closes it while it should stay open', () => {
    renderDialog(true, () => undefined);
    const dialog = screen.getByRole('dialog', { name: 'Titre' });

    (dialog as HTMLDialogElement).close();
    fireEvent(dialog, new Event('close'));

    expect(dialog).toHaveAttribute('open');
  });

  it('closes when the caller asks', () => {
    const { rerender } = renderDialog(true, () => undefined);
    const dialog = screen.getByRole('dialog', { name: 'Titre' });

    rerender(
      <Dialog open={false} onClose={() => undefined} title="Titre" actions={null}>
        <p>Explication</p>
      </Dialog>,
    );

    expect(dialog).not.toHaveAttribute('open');
  });
});
