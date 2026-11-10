/**
 * Unit tests of the root component: the frame shown on every screen. The
 * language behaviour is covered by `App.i18n.test.tsx`.
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from './App.tsx';

beforeEach(() => {
  localStorage.clear();
});

describe('App', () => {
  it('shows the project name as the page heading', () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Huis clos');
  });

  it('shows the educational warning inside the main landmark', () => {
    render(<App />);

    expect(screen.getByRole('main')).toHaveTextContent(/Projet pédagogique, non audité/);
  });
});
