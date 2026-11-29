import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canAutomaticallySignIn,
  navigateToSignIn,
  removeAuthenticationQuery,
} from './authentication.js';

afterEach(() => vi.unstubAllGlobals());

function browser(href = 'https://spotter.example/workout?view=sets#exercise') {
  const storage = new Map<string, string>();
  const windowMock = {
    location: { href, assign: vi.fn() },
    history: { state: { frame: 1 }, replaceState: vi.fn() },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  };
  vi.stubGlobal('window', windowMock);
  vi.stubGlobal('navigator', { onLine: true });
  return windowMock;
}

describe('login navigation', () => {
  it('preserves the current origin, path, query, and fragment and prevents repeated automatic redirects', () => {
    const windowMock = browser();
    expect(canAutomaticallySignIn()).toBe(true);
    navigateToSignIn();
    expect(windowMock.location.assign).toHaveBeenCalledWith(
      'https://spotter.example/workout?view=sets&spotter-login=1#exercise',
    );
    expect(canAutomaticallySignIn()).toBe(false);
  });

  it('allows a new automatic redirect after the cooldown', () => {
    const windowMock = browser();
    windowMock.sessionStorage.setItem(
      'spotter-last-login-redirect',
      String(Date.now() - 60_001),
    );
    expect(canAutomaticallySignIn()).toBe(true);
  });

  it('does not navigate or consume the cooldown while offline', () => {
    const windowMock = browser();
    vi.stubGlobal('navigator', { onLine: false });
    navigateToSignIn();
    expect(windowMock.location.assign).not.toHaveBeenCalled();
    expect(canAutomaticallySignIn()).toBe(true);
  });

  it('falls back to explicit sign-in if session storage is blocked', () => {
    const windowMock = browser();
    windowMock.sessionStorage.getItem = () => {
      throw new Error('Storage blocked');
    };
    windowMock.sessionStorage.setItem = () => {
      throw new Error('Storage blocked');
    };
    expect(canAutomaticallySignIn()).toBe(false);
    navigateToSignIn();
    expect(windowMock.location.assign).toHaveBeenCalledOnce();
  });

  it('removes only the login marker after returning, preserving history state', () => {
    const windowMock = browser(
      'https://spotter.example/history?spotter-login=1&view=sets#exercise',
    );
    removeAuthenticationQuery();
    expect(windowMock.history.replaceState).toHaveBeenCalledWith(
      { frame: 1 },
      '',
      'https://spotter.example/history?view=sets#exercise',
    );
  });
});
