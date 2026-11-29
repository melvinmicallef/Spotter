export const AUTHENTICATION_QUERY = 'spotter-login';
const LAST_REDIRECT_KEY = 'spotter-last-login-redirect';
const REDIRECT_COOLDOWN_MS = 60_000;

export function canAutomaticallySignIn() {
  try {
    const lastRedirect = window.sessionStorage.getItem(LAST_REDIRECT_KEY);
    return (
      lastRedirect === null ||
      Date.now() - Number(lastRedirect) >= REDIRECT_COOLDOWN_MS
    );
  } catch {
    // Without a durable loop guard, leave navigation to the Sign in button.
    return false;
  }
}

export function navigateToSignIn() {
  if (!navigator.onLine) return;
  try {
    window.sessionStorage.setItem(LAST_REDIRECT_KEY, String(Date.now()));
  } catch {
    // Explicit sign-in still works when session storage is unavailable.
  }
  const destination = new URL(window.location.href);
  destination.searchParams.set(AUTHENTICATION_QUERY, '1');
  // This navigation bypasses the cached shell and reaches the access proxy.
  window.location.assign(destination.href);
}

export function removeAuthenticationQuery() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(AUTHENTICATION_QUERY)) return;
  url.searchParams.delete(AUTHENTICATION_QUERY);
  window.history.replaceState(window.history.state, '', url.href);
}
