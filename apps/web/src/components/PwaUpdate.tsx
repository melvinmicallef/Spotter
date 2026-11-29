import { useEffect, useRef, useState } from 'react';
import { preparePageNavigation } from '../shared/navigation-guard.js';
import { pauseRequestsForUpdate } from '../shared/api.js';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function PwaUpdate() {
  const [update, setUpdate] = useState<ServiceWorkerRegistration | null>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(
    null,
  );
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const updateRequested = useRef(false);
  const resumeRequests = useRef<(() => void) | undefined>(undefined);
  const activationTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  async function applyUpdate() {
    if (!update || updateRequested.current) return;
    updateRequested.current = true;
    setUpdating(true);
    setUpdateError(null);
    try {
      if (!(await preparePageNavigation())) {
        setUpdateError(
          'Save your workout changes before updating. Your current app remains open.',
        );
        return;
      }
      if (update.waiting) {
        resumeRequests.current = pauseRequestsForUpdate();
        activationTimeout.current = setTimeout(() => {
          activationTimeout.current = undefined;
          updateRequested.current = false;
          resumeRequests.current?.();
          resumeRequests.current = undefined;
          setUpdating(false);
          setUpdateError(
            'The update did not activate. Reconnect and try again.',
          );
        }, 30_000);
        update.waiting.postMessage({ type: 'SKIP_WAITING' });
        return;
      }
      window.location.reload();
    } catch {
      resumeRequests.current?.();
      resumeRequests.current = undefined;
      clearTimeout(activationTimeout.current);
      activationTimeout.current = undefined;
      setUpdateError(
        'The update could not be applied. Try again when connected.',
      );
    } finally {
      if (activationTimeout.current === undefined) {
        updateRequested.current = false;
        setUpdating(false);
      }
    }
  }

  useEffect(() => {
    let cancelled = false;
    let registration: ServiceWorkerRegistration | undefined;
    const observed = new Set<ServiceWorker>();
    const checkWaiting = () => {
      if (cancelled || !registration) return;
      if (registration.waiting && navigator.serviceWorker.controller)
        setUpdate(registration);
      else if (registration.active) setOfflineReady(true);
    };
    const observeInstalling = () => {
      const worker = registration?.installing;
      if (!worker || observed.has(worker)) return;
      observed.add(worker);
      worker.addEventListener('statechange', checkWaiting);
    };
    const handleControllerChange = () => {
      if (!updateRequested.current) return;
      clearTimeout(activationTimeout.current);
      activationTimeout.current = undefined;
      void preparePageNavigation()
        .then((saved) => {
          if (cancelled) return;
          if (saved) window.location.reload();
          else {
            resumeRequests.current?.();
            resumeRequests.current = undefined;
            updateRequested.current = false;
            setUpdating(false);
            setUpdateError(
              'Save your workout changes before reloading the update.',
            );
          }
        })
        .catch(() => {
          resumeRequests.current?.();
          resumeRequests.current = undefined;
          updateRequested.current = false;
          setUpdating(false);
          setUpdateError(
            'Save your workout changes before reloading the update.',
          );
        });
    };
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        handleControllerChange,
      );
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((value) => {
          if (cancelled) return;
          registration = value;
          registration.addEventListener('updatefound', observeInstalling);
          observeInstalling();
          checkWaiting();
        })
        .catch(() => {});
    }

    const handleInstallPrompt = (event: Event) => {
      const promptEvent = event as InstallPromptEvent;
      if (typeof promptEvent.prompt !== 'function') return;
      event.preventDefault();
      setInstallPrompt(promptEvent);
    };
    const handleInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', handleInstallPrompt);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      cancelled = true;
      clearTimeout(activationTimeout.current);
      resumeRequests.current?.();
      resumeRequests.current = undefined;
      registration?.removeEventListener('updatefound', observeInstalling);
      for (const worker of observed)
        worker.removeEventListener('statechange', checkWaiting);
      if ('serviceWorker' in navigator)
        navigator.serviceWorker.removeEventListener(
          'controllerchange',
          handleControllerChange,
        );
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  if (!update && !offlineReady && !installPrompt) return null;

  function installApp() {
    if (!installPrompt) return;
    void installPrompt
      .prompt()
      .then(() => installPrompt.userChoice)
      .catch(() => {})
      .finally(() => setInstallPrompt(null));
  }

  return (
    <div className="update-banner" role="status">
      <span>
        {update
          ? 'An update is ready.'
          : offlineReady
            ? 'Spotter is ready offline.'
            : 'Install Spotter on this device.'}
      </span>
      {installPrompt && (
        <button type="button" onClick={installApp}>
          Install
        </button>
      )}
      {update && (
        <button
          type="button"
          disabled={updating}
          onClick={() => void applyUpdate()}
        >
          Update now
        </button>
      )}
      {updateError && <span role="alert">{updateError}</span>}
      <button
        className="icon-button"
        type="button"
        aria-label="Dismiss"
        disabled={updating}
        onClick={() => {
          setUpdate(null);
          setOfflineReady(false);
          setInstallPrompt(null);
        }}
      >
        ×
      </button>
    </div>
  );
}
