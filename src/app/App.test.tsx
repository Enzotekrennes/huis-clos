/**
 * Unit tests of the root component: the home page, client-side routing (the
 * Chat Control page, back button, malformed room links, unknown addresses)
 * and the browser tab title. The language behaviour is covered by
 * `App.i18n.test.tsx`; the room screens by `room/RoomScreen.test.tsx`.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App.tsx';

beforeEach(() => {
  localStorage.clear();
  // jsdom has no layout: scrolling after a navigation is a no-op here.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('home page', () => {
  it('shows the brand, the promise and the long warning', () => {
    render(<App />);

    expect(screen.getByRole('link', { name: /^Huis clos/ })).toHaveAttribute('href', '/');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Une messagerie chiffrée de bout en bout, faite pour être lue.',
    );
    expect(screen.getByRole('main')).toHaveTextContent(/Projet pédagogique, non audité/);
    expect(document.title).toBe('Huis clos');
  });

  it('creates a room at a fresh 128-bit address and greets its creator', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Créer une salle' }));

    expect(window.location.pathname).toMatch(/^\/r\/[A-Za-z0-9_-]{22}$/);
    expect(screen.getByText('Salle créée')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /^Alice/ })).toBeChecked();
    expect(document.title).toBe('Salle · Huis clos');
  });
});

describe('routing', () => {
  it('opens the Chat Control page from its link and comes back with the back button', () => {
    render(<App />);

    fireEvent.click(
      screen.getByRole('link', { name: 'Chat Control et le chiffrement de bout en bout' }),
    );
    expect(window.location.pathname).toBe('/pourquoi-chat-control');
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Chat Control et le chiffrement de bout en bout',
      }),
    ).toBeInTheDocument();

    act(() => {
      window.history.back();
    });
    // jsdom runs history traversal asynchronously and then fires popstate.
    return vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Créer une salle' })).toBeInTheDocument();
    });
  });

  it('explains a malformed room link and leads home', () => {
    window.history.replaceState(null, '', '/r/not-a-room');
    render(<App />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Lien de salle invalide' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('Lien de salle invalide · Huis clos');
    expect(screen.getByRole('note')).toHaveTextContent('Projet pédagogique, non audité');
    fireEvent.click(screen.getByRole('link', { name: 'Retour à l’accueil' }));
    expect(window.location.pathname).toBe('/');
  });

  it('answers an unknown address with a page that leads home', () => {
    window.history.replaceState(null, '', '/nowhere');
    render(<App />);

    expect(screen.getByRole('heading', { level: 1, name: 'Page introuvable' })).toBeInTheDocument();
    expect(document.title).toBe('Page introuvable · Huis clos');
    expect(screen.getByRole('note')).toHaveTextContent('Projet pédagogique, non audité');
    expect(screen.getByRole('link', { name: 'Retour à l’accueil' })).toHaveAttribute('href', '/');
  });
});
