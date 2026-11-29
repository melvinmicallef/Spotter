import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  DayOfWeek,
  Exercise,
  ExerciseMedia,
  Muscle,
  Workout,
  WorkoutTemplate,
} from '@spotter/shared';
import { exerciseMediaSchema } from '@spotter/shared';

import {
  ApiClientError,
  api,
  onAuthenticationRequired,
} from '../shared/api.js';
import {
  canAutomaticallySignIn,
  navigateToSignIn,
} from '../shared/authentication.js';
import { ExercisesView } from '../features/catalogue/CatalogueView.js';
import { HistoryView } from '../features/history/HistoryView.js';
import { MusclesView } from '../features/catalogue/MusclesView.js';
import { SettingsView } from '../features/settings/SettingsView.js';
import { StatusBar } from '../features/offline/StatusBar.js';
import { StretchingView } from '../features/settings/StretchingView.js';
import { TemplatesView } from '../features/templates/TemplatesView.js';
import { WorkoutView } from '../features/workouts/WorkoutView.js';
import { localRepository } from '../features/offline/db.js';
import { pathForView, viewFromPath, type View } from '../shared/routes.js';
import { appNavigation } from '../shared/app-navigation.js';
import { registerNavigationGuard } from '../shared/navigation-guard.js';
import { ActiveWorkoutConflictError } from '../features/offline/db.js';
import {
  isoWeekKey,
  nextAvailableDay,
  type WeekProgress,
} from '../features/workouts/schedule.js';
import {
  drainOutbox,
  refreshReferences,
  updateCachedReferences,
} from '../features/offline/sync.js';
import { applyTheme, initialTheme } from '../features/settings/theme.js';
import type { Theme } from '../features/settings/theme.js';
import {
  applyMeasurementSystem,
  distanceUnitFor,
  initialMeasurementSystem,
  weightUnitFor,
} from '../features/settings/measurement-system.js';
import type { MeasurementSystem } from '../features/settings/measurement-system.js';
import { todayDayOfWeek } from '../shared/weekdays.js';
import {
  addExercise,
  addSet,
  createWorkout,
  finishWorkout,
  moveExercise,
  removeExercise,
  removeSet,
  setExerciseCompleted,
  updateIntervalSettings,
  updateSet,
} from '../features/workouts/workout.js';

const STRETCHING_POSTER_STORAGE_KEY = 'spotter-stretching-poster';
const EMPTY_WEEK_PROGRESS: WeekProgress = { completedDays: [] };

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const view = viewFromPath(pathname);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [measurementSystem, setMeasurementSystem] = useState<MeasurementSystem>(
    initialMeasurementSystem,
  );
  const [stretchingPoster, setStretchingPoster] =
    useState<ExerciseMedia | null>(initialStretchingPoster);
  const weightUnit = weightUnitFor(measurementSystem);
  const distanceUnit = distanceUnitFor(measurementSystem);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [networkOnline, setNetworkOnline] = useState(() => navigator.onLine);
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  const [activeWorkout, setActiveWorkout] = useState<Workout>();
  const [localWorkouts, setLocalWorkouts] = useState<Workout[]>([]);
  const [serverWorkouts, setServerWorkouts] = useState<Workout[]>([]);
  const [muscles, setMuscles] = useState<Muscle[]>([]);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [templates, setTemplates] = useState<WorkoutTemplate[]>([]);
  const [weekProgressRecord, setWeekProgressRecord] = useState<{
    templateId: string;
    weekKey: string;
    progress: WeekProgress;
  }>();
  const [calendarNow, setCalendarNow] = useState(() => new Date());
  const [daySelection, setDaySelection] = useState<{
    dateKey: string;
    day: DayOfWeek;
  }>();
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncErrorDetails, setSyncErrorDetails] = useState<unknown>();
  const [retryAfterMs, setRetryAfterMs] = useState<number | null>(null);
  const [message, setToastMessage] = useState<{ text: string } | null>(null);
  const [showExitPrompt, setShowExitPrompt] = useState(false);
  const setMessage = useCallback((text: string | null) => {
    setToastMessage(text === null ? null : { text });
  }, []);
  const [ready, setReady] = useState(false);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [localSaveError, setLocalSaveError] = useState<string | null>(null);
  const [localWritesPending, setLocalWritesPending] = useState(false);
  const [retryingLocalSave, setRetryingLocalSave] = useState(false);
  const activeWorkoutRef = useRef<Workout | undefined>(undefined);
  const saveQueueRef = useRef(Promise.resolve());
  const localSaveFailedRef = useRef(false);
  const pendingLocalWritesRef = useRef(0);
  const failedLocalSaveRef = useRef<
    | { kind: 'save'; workout: Workout; consumesTemplateDay: boolean }
    | { kind: 'cancel'; workoutId: string }
    | null
  >(null);
  const signingInRef = useRef(false);
  const authenticationEpochRef = useRef(0);
  const serverStateEpochRef = useRef(0);
  const today = todayDayOfWeek(calendarNow);
  const currentWeekKey = isoWeekKey(calendarNow);
  const localDateKey = `${calendarNow.getFullYear()}-${calendarNow.getMonth()}-${calendarNow.getDate()}`;
  const selectedDay =
    daySelection?.dateKey === localDateKey ? daySelection.day : today;
  const activeTemplate = useMemo(
    () => templates.find((template) => template.isActive),
    [templates],
  );
  const weekProgressReady =
    !activeTemplate ||
    (weekProgressRecord?.templateId === activeTemplate.id &&
      weekProgressRecord.weekKey === currentWeekKey);
  const weekProgress =
    weekProgressReady && weekProgressRecord
      ? weekProgressRecord.progress
      : EMPTY_WEEK_PROGRESS;
  const history = useMemo(() => {
    const merged = new Map(
      serverWorkouts
        .filter((workout) => workout.status === 'completed')
        .map((workout) => [workout.id, workout]),
    );
    for (const workout of localWorkouts) {
      if (workout.status === 'completed' && !merged.has(workout.id))
        merged.set(workout.id, workout);
    }
    return [...merged.values()].sort(
      (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt),
    );
  }, [localWorkouts, serverWorkouts]);
  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setToastMessage(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [message]);
  useEffect(() => {
    const nextMidnight = new Date();
    nextMidnight.setHours(24, 0, 0, 25);
    const timeout = window.setTimeout(
      () => setCalendarNow(new Date()),
      Math.max(1, nextMidnight.getTime() - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [calendarNow]);
  useEffect(() => {
    try {
      if (stretchingPoster) {
        window.localStorage.setItem(
          STRETCHING_POSTER_STORAGE_KEY,
          JSON.stringify(stretchingPoster),
        );
      } else {
        window.localStorage.removeItem(STRETCHING_POSTER_STORAGE_KEY);
      }
    } catch {
      // Local cache is optional; the server remains the source of truth.
    }
  }, [stretchingPoster]);
  useEffect(
    () => applyMeasurementSystem(measurementSystem),
    [measurementSystem],
  );

  useEffect(() => {
    return appNavigation().subscribe((path) => {
      setPathname(path);
      window.scrollTo({ top: 0 });
    });
  }, []);

  useEffect(() => appNavigation().subscribeToExitPrompt(setShowExitPrompt), []);

  useEffect(() => {
    if (!activeTemplate) return;
    let cancelled = false;
    void localRepository
      .weekProgress(activeTemplate.id, currentWeekKey)
      .then((progress) => {
        if (!cancelled)
          setWeekProgressRecord({
            templateId: activeTemplate.id,
            weekKey: currentWeekKey,
            progress,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [activeTemplate, currentWeekKey]);

  const loadLocal = useCallback(async () => {
    const [active, workouts, references, outbox] = await Promise.all([
      localRepository.activeWorkout(),
      localRepository.workouts(),
      localRepository.references(),
      localRepository.outbox(Number.MAX_SAFE_INTEGER),
    ]);
    const activeCachedTemplate = references.templates.find(
      (template) => template.isActive,
    );
    const weekKey = isoWeekKey();
    const progress = activeCachedTemplate
      ? await localRepository.weekProgress(activeCachedTemplate.id, weekKey)
      : EMPTY_WEEK_PROGRESS;
    setActiveWorkout(active);
    activeWorkoutRef.current = active;
    setLocalWorkouts(workouts);
    setMuscles(references.muscles.filter((muscle) => muscle.isBuiltin));
    setExercises(references.exercises);
    setTemplates(references.templates);
    setWeekProgressRecord(
      activeCachedTemplate
        ? { templateId: activeCachedTemplate.id, weekKey, progress }
        : undefined,
    );
    setPending(outbox.length);
  }, []);

  const waitForLocalSaves = useCallback(async () => {
    try {
      // Changes can be queued while an earlier IndexedDB write is finishing.
      let queue: Promise<void>;
      do {
        queue = saveQueueRef.current;
        await queue;
      } while (queue !== saveQueueRef.current);
      if (localSaveFailedRef.current) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(
    () => registerNavigationGuard(waitForLocalSaves),
    [waitForLocalSaves],
  );

  const signIn = useCallback(async () => {
    if (signingInRef.current || !navigator.onLine) return;
    signingInRef.current = true;
    try {
      if (!(await waitForLocalSaves())) {
        setMessage(
          'Unable to sign in until workout changes are saved. Retry saving your change.',
        );
        signingInRef.current = false;
        return;
      }
      if (!navigator.onLine) {
        signingInRef.current = false;
        return;
      }
      navigateToSignIn();
    } catch {
      signingInRef.current = false;
      setMessage(
        'Unable to open sign in. Your workout remains on this device.',
      );
    }
  }, [setMessage, waitForLocalSaves]);

  useEffect(
    () =>
      onAuthenticationRequired(() => {
        authenticationEpochRef.current += 1;
        setAuthenticationRequired(true);
        setOnline(false);
        setRetryAfterMs(null);
        if (canAutomaticallySignIn()) void signIn();
      }),
    [signIn],
  );

  const syncNow = useCallback(async () => {
    if (!navigator.onLine) return;
    const authenticationEpoch = authenticationEpochRef.current;
    const serverStateEpoch = serverStateEpochRef.current;
    setSyncing(true);
    try {
      const result = await drainOutbox();
      setPending(result.pending);
      setSyncError(
        result.failures[0]
          ? `${result.failures[0].code}: ${result.failures[0].message}`
          : result.error,
      );
      setSyncErrorDetails(result.failures[0]?.details);
      setRetryAfterMs(result.retryAfterMs);
      if (
        result.failures.some(
          (failure) => failure.code === 'AUTHENTICATION_REQUIRED',
        )
      ) {
        setOnline(false);
        return;
      }
      const [references, workouts, settings] = await Promise.all([
        refreshReferences(),
        api.workouts(),
        api.settings(),
      ]);
      if (serverStateEpoch !== serverStateEpochRef.current) return;
      await localRepository.cacheWorkouts(workouts).catch(() => {
        setMessage('History loaded, but could not be cached for offline use.');
      });
      const activeServerTemplate = references.templates.find(
        (template) => template.isActive,
      );
      const weekKey = isoWeekKey();
      const progress = activeServerTemplate
        ? await localRepository.weekProgress(activeServerTemplate.id, weekKey)
        : EMPTY_WEEK_PROGRESS;
      // An older refresh must not undo a newer authentication failure.
      if (
        authenticationEpoch !== authenticationEpochRef.current ||
        serverStateEpoch !== serverStateEpochRef.current
      )
        return;
      setMuscles(references.muscles.filter((muscle) => muscle.isBuiltin));
      setExercises(references.exercises);
      setTemplates(references.templates);
      setWeekProgressRecord(
        activeServerTemplate
          ? { templateId: activeServerTemplate.id, weekKey, progress }
          : undefined,
      );
      setServerWorkouts(workouts);
      setStretchingPoster(settings.stretchingPoster);
      setAuthenticationRequired(false);
      // This refresh may finish after an offline event has already fired.
      setOnline(navigator.onLine);
    } catch (error) {
      setOnline(false);
      if (authenticationEpoch !== authenticationEpochRef.current) {
        setRetryAfterMs(null);
        return;
      }
      setRetryAfterMs((current) =>
        error instanceof ApiClientError && error.status === 401
          ? null
          : (current ?? 5_000),
      );
      setSyncError(
        error instanceof Error
          ? error.message
          : 'Unable to refresh server data',
      );
      setSyncErrorDetails(undefined);
    } finally {
      setSyncing(false);
    }
  }, [setMessage]);

  const hydrate = useCallback(async () => {
    setHydrationError(null);
    try {
      await loadLocal();
      setReady(true);
      void syncNow();
    } catch (error) {
      setHydrationError(
        error instanceof Error
          ? error.message
          : 'Local workout storage is unavailable.',
      );
    }
  }, [loadLocal, syncNow]);

  useEffect(() => {
    // Hydration is an asynchronous subscription to external IndexedDB state.
    void hydrate();
    const handleOnline = () => {
      setNetworkOnline(true);
      void syncNow();
    };
    const handleOffline = () => {
      setNetworkOnline(false);
      setOnline(false);
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Back from the proxy can restore this document from the browser cache.
      signingInRef.current = false;
      setNetworkOnline(navigator.onLine);
      if (navigator.onLine) void syncNow();
    };
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (localSaveFailedRef.current || pendingLocalWritesRef.current > 0) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hydrate, syncNow]);

  useEffect(() => {
    if (!navigator.onLine || retryAfterMs == null) return;
    const timeout = window.setTimeout(() => void syncNow(), retryAfterMs);
    return () => window.clearTimeout(timeout);
  }, [pending, retryAfterMs, syncNow]);

  function persistWorkout(workout: Workout, consumesTemplateDay = false) {
    pendingLocalWritesRef.current += 1;
    setLocalWritesPending(true);
    const completionWeekKey = consumesTemplateDay
      ? isoWeekKey(new Date(workout.completedAt ?? workout.startedAt))
      : undefined;
    saveQueueRef.current = saveQueueRef.current
      .then(async () => {
        await localRepository.saveWorkout(workout, completionWeekKey);
        localSaveFailedRef.current = false;
        failedLocalSaveRef.current = null;
        setLocalSaveError(null);
        setLocalWorkouts(await localRepository.workouts());
        setPending(
          (await localRepository.outbox(Number.MAX_SAFE_INTEGER)).length,
        );
        if (
          completionWeekKey === currentWeekKey &&
          workout.templateId === activeTemplate?.id
        ) {
          const progress = await localRepository.weekProgress(
            workout.templateId,
            completionWeekKey,
          );
          setWeekProgressRecord({
            templateId: workout.templateId,
            weekKey: completionWeekKey,
            progress,
          });
          if (workout.templateDay === selectedDay) {
            setDaySelection({
              dateKey: localDateKey,
              day: nextAvailableDay(today, progress.completedDays),
            });
          }
        }
        if (navigator.onLine) void syncNow();
      })
      .catch(async (error: unknown) => {
        if (error instanceof ActiveWorkoutConflictError) {
          await loadLocal();
          localSaveFailedRef.current = false;
          setMessage(error.message);
          return;
        }
        localSaveFailedRef.current = true;
        failedLocalSaveRef.current = {
          kind: 'save',
          workout,
          consumesTemplateDay,
        };
        setLocalSaveError(
          'Workout changes could not be saved on this device. Keep this app open and retry saving.',
        );
        setMessage(
          error instanceof Error
            ? `This change could not be saved: ${error.message}`
            : 'This change could not be saved',
        );
      })
      .finally(() => {
        pendingLocalWritesRef.current -= 1;
        setLocalWritesPending(pendingLocalWritesRef.current > 0);
      });
    return saveQueueRef.current;
  }

  function navigatePath(nextPath: string) {
    appNavigation().navigate(nextPath);
  }

  function navigate(nextView: View) {
    navigatePath(pathForView(nextView));
  }

  function goHome() {
    if (view === 'workout' && !activeWorkout) {
      setCalendarNow(new Date());
      setDaySelection(undefined);
    }
    navigate('workout');
  }

  async function changeStretchingPoster(file: File | null) {
    if (!navigator.onLine)
      throw new Error('Connect to the server to change the stretching poster.');

    let uploaded: ExerciseMedia | undefined;
    try {
      if (file) uploaded = await api.uploadImage(file);
      const settings = await api.updateSettings({
        stretchingPosterId: uploaded?.id ?? null,
      });
      setStretchingPoster(settings.stretchingPoster);
    } catch (error) {
      if (uploaded) await api.deleteMedia(uploaded.id).catch(() => {});
      throw error;
    }
  }

  function mutateWorkout(update: (workout: Workout) => Workout) {
    const current = activeWorkoutRef.current;
    if (!current) return;
    let next: Workout;
    try {
      next = update(current);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : 'This workout change is invalid.',
      );
      return;
    }
    activeWorkoutRef.current = next.status === 'in_progress' ? next : undefined;
    setActiveWorkout(activeWorkoutRef.current);
    persistWorkout(
      next,
      current.status === 'in_progress' && next.status === 'completed',
    );
  }

  function start(
    template: WorkoutTemplate,
    dayOfWeek: DayOfWeek,
    repeatCompleted = false,
  ) {
    if (localSaveFailedRef.current || pendingLocalWritesRef.current > 0) return;
    if (activeWorkoutRef.current) return;
    if (!weekProgressReady) return;
    if (weekProgress.completedDays.includes(dayOfWeek) && !repeatCompleted)
      return;
    const workout = createWorkout(template, dayOfWeek, history);
    activeWorkoutRef.current = workout;
    setActiveWorkout(workout);
    persistWorkout(workout);
  }

  function selectWorkoutDay(dayOfWeek: DayOfWeek, allowCompleted = false) {
    if (!weekProgressReady) return;
    if (weekProgress.completedDays.includes(dayOfWeek) && !allowCompleted)
      return;
    setDaySelection({ dateKey: localDateKey, day: dayOfWeek });
  }

  async function cancelActiveWorkout(workoutId = activeWorkoutRef.current?.id) {
    if (!workoutId) return;
    try {
      // Cancellation must also finish before an authentication navigation.
      saveQueueRef.current = saveQueueRef.current.then(async () => {
        await localRepository.cancelWorkout(workoutId);
        localSaveFailedRef.current = false;
        failedLocalSaveRef.current = null;
        setLocalSaveError(null);
      });
      await saveQueueRef.current;
      activeWorkoutRef.current = undefined;
      setActiveWorkout(undefined);
      setLocalWorkouts(await localRepository.workouts());
      const outbox = await localRepository.outbox(Number.MAX_SAFE_INTEGER);
      setPending(outbox.length);
      setMessage('Workout cancelled. You can still use this day this week.');
      if (navigator.onLine) void syncNow();
    } catch (error) {
      localSaveFailedRef.current = true;
      failedLocalSaveRef.current = { kind: 'cancel', workoutId };
      setLocalSaveError(
        'Workout cancellation could not be saved on this device. Keep this app open and retry saving.',
      );
      // Keep the queue usable for the next local save after a failed cancel.
      saveQueueRef.current = saveQueueRef.current.catch(() => {});
      setMessage(
        error instanceof Error
          ? `Unable to cancel workout: ${error.message}`
          : 'Unable to cancel workout',
      );
    }
  }

  async function retryLocalSave() {
    const failed = failedLocalSaveRef.current;
    if (!failed || retryingLocalSave) return;
    setRetryingLocalSave(true);
    try {
      if (failed.kind === 'save')
        await persistWorkout(failed.workout, failed.consumesTemplateDay);
      else await cancelActiveWorkout(failed.workoutId);
    } finally {
      setRetryingLocalSave(false);
    }
  }

  const refreshOnlineReferences = useCallback(async () => {
    const epoch = serverStateEpochRef.current;
    let references: Awaited<ReturnType<typeof refreshReferences>>;
    try {
      references = await refreshReferences();
    } catch (error) {
      setOnline(false);
      setRetryAfterMs(
        error instanceof ApiClientError && error.status === 401 ? null : 5_000,
      );
      throw error;
    }
    const activeServerTemplate = references.templates.find(
      (template) => template.isActive,
    );
    const weekKey = isoWeekKey();
    const progress = activeServerTemplate
      ? await localRepository.weekProgress(activeServerTemplate.id, weekKey)
      : EMPTY_WEEK_PROGRESS;
    if (epoch !== serverStateEpochRef.current) return;
    setMuscles(references.muscles.filter((muscle) => muscle.isBuiltin));
    setExercises(references.exercises);
    setTemplates(references.templates);
    setWeekProgressRecord(
      activeServerTemplate
        ? { templateId: activeServerTemplate.id, weekKey, progress }
        : undefined,
    );
  }, []);

  async function commitExercise(exercise: Exercise) {
    serverStateEpochRef.current += 1;
    setExercises((current) => [
      ...current.filter((entry) => entry.id !== exercise.id),
      exercise,
    ]);
    await updateCachedReferences(() =>
      localRepository.cacheExercise(exercise),
    ).catch(() =>
      setMessage('Exercise saved, but could not be cached for offline use.'),
    );
  }

  async function commitTemplate(template: WorkoutTemplate) {
    serverStateEpochRef.current += 1;
    setTemplates((current) => [
      ...current
        .filter((entry) => entry.id !== template.id)
        .map((entry) =>
          template.isActive
            ? { ...entry, isActive: false, activeSince: null }
            : entry,
        ),
      template,
    ]);
    await updateCachedReferences(() =>
      localRepository.cacheTemplate(template),
    ).catch(() =>
      setMessage('Template saved, but could not be cached for offline use.'),
    );
  }

  async function commitExerciseDeletion(id: string) {
    serverStateEpochRef.current += 1;
    setExercises((current) => current.filter((entry) => entry.id !== id));
    await updateCachedReferences(() =>
      localRepository.removeCachedExercise(id),
    ).catch(() =>
      setMessage('Exercise deleted. Reconnect to refresh cached data.'),
    );
  }

  async function commitTemplateDeletion(id: string) {
    serverStateEpochRef.current += 1;
    setTemplates((current) => current.filter((entry) => entry.id !== id));
    await updateCachedReferences(() =>
      localRepository.removeCachedTemplate(id),
    ).catch(() =>
      setMessage('Template deleted. Reconnect to refresh cached data.'),
    );
  }

  async function deleteHistoryWorkout(workout: Workout) {
    if (!navigator.onLine) {
      setMessage('Connect to the server before deleting a history item.');
      return;
    }

    try {
      await saveQueueRef.current;
      const syncResult = await drainOutbox();
      setPending(syncResult.pending);
      if (syncResult.pending > 0 || syncResult.failures.length > 0) {
        throw new Error(
          syncResult.error ??
            'Pending workout changes must sync before deleting history.',
        );
      }

      await api.deleteWorkout(workout.id);
      serverStateEpochRef.current += 1;
      await localRepository.deleteWorkout(workout.id);
      setLocalWorkouts((current) =>
        current.filter((item) => item.id !== workout.id),
      );
      setServerWorkouts((current) =>
        current.filter((item) => item.id !== workout.id),
      );
      setPending(
        (await localRepository.outbox(Number.MAX_SAFE_INTEGER)).length,
      );
      setMessage('History item deleted.');
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `Unable to delete history item: ${error.message}`
          : 'Unable to delete history item',
      );
    }
  }

  async function saveHistoryWorkout(workout: Workout): Promise<Workout> {
    if (!navigator.onLine)
      throw new Error('Connect to the server before editing workout history.');

    await saveQueueRef.current;
    const syncResult = await drainOutbox();
    setPending(syncResult.pending);
    if (syncResult.pending > 0 || syncResult.failures.length > 0) {
      throw new Error(
        syncResult.error ??
          'Pending workout changes must sync before editing history.',
      );
    }

    const updatedWorkout = await api.updateCompletedWorkout(workout.id, {
      exercises: workout.exercises.map((exercise) => ({
        id: exercise.id,
        ...(exercise.exerciseType === 'cardio' &&
        exercise.cardioMode === 'interval'
          ? {
              intervalPrepSeconds: exercise.intervalPrepSeconds ?? 0,
              intervalWorkSeconds: exercise.intervalWorkSeconds ?? 30,
              intervalRestSeconds: exercise.intervalRestSeconds ?? 30,
              intervalIterations: exercise.intervalIterations ?? 8,
            }
          : {}),
        sets: exercise.sets.map((set) => ({
          id: set.id,
          reps: set.reps,
          weight: set.weight,
          weightUnit: set.weightUnit,
          durationSeconds: set.durationSeconds,
          distance: set.distance,
          distanceUnit: set.distanceUnit,
        })),
      })),
    });
    serverStateEpochRef.current += 1;
    await localRepository.cacheWorkouts([updatedWorkout]).catch(() => {
      setMessage('Workout updated, but could not be cached for offline use.');
    });
    setLocalWorkouts((current) => [
      ...current.filter((entry) => entry.id !== updatedWorkout.id),
      updatedWorkout,
    ]);
    setServerWorkouts((current) =>
      current.map((item) =>
        item.id === updatedWorkout.id ? updatedWorkout : item,
      ),
    );
    setMessage('History item updated.');
    return updatedWorkout;
  }

  if (!ready) {
    return (
      <main className="loading">
        <img className="brand-mark" src="/spotter-runner-192.png" alt="" />
        {hydrationError ? (
          <>
            <p role="alert">
              Local workout data could not be opened: {hydrationError}
            </p>
            <p>
              Your browser data has been kept. Retry opening storage to resume.
            </p>
            <button type="button" onClick={() => void hydrate()}>
              Retry opening local data
            </button>
          </>
        ) : (
          <p>Loading your training data…</p>
        )}
      </main>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <button className="brand" type="button" onClick={goHome}>
          <img className="brand-mark" src="/spotter-runner-192.png" alt="" />
          <span>Spotter</span>
        </button>
        <div className="header-actions">
          <StatusBar
            online={online}
            networkOnline={networkOnline}
            pending={pending}
            syncing={syncing}
            syncError={syncError}
            syncErrorDetails={syncErrorDetails}
            authenticationRequired={authenticationRequired}
            onSignIn={() => void signIn()}
            onRetry={() => void syncNow()}
          />
        </div>
      </header>

      {showExitPrompt ? (
        <div className="toast" role="status">
          <span>Press back again to exit.</span>
        </div>
      ) : (
        message && (
          <div className="toast" role="alert">
            <span>{message.text}</span>
            <button
              className="icon-button"
              type="button"
              aria-label="Dismiss message"
              onClick={() => setMessage(null)}
            >
              ×
            </button>
          </div>
        )
      )}

      <main>
        {localSaveError && (
          <div className="notice" role="status">
            <span>{localSaveError}</span>{' '}
            <button
              type="button"
              disabled={retryingLocalSave || localWritesPending}
              onClick={() => void retryLocalSave()}
            >
              Retry saving workout
            </button>
          </div>
        )}
        {view === 'workout' && (
          <WorkoutView
            workout={activeWorkout}
            previousWorkouts={history}
            exercises={exercises}
            activeTemplate={activeTemplate}
            today={today}
            selectedDay={selectedDay}
            completedDays={weekProgress.completedDays}
            weekProgressReady={weekProgressReady}
            canStart={!localSaveError && !localWritesPending}
            weightUnit={weightUnit}
            distanceUnit={distanceUnit}
            onStart={start}
            onSelectDay={selectWorkoutDay}
            onCancelWorkout={() => void cancelActiveWorkout()}
            onShowStretching={() => navigate('stretching')}
            onChange={mutateWorkout}
            actions={{
              addExercise,
              removeExercise,
              moveExercise,
              addSet,
              removeSet,
              updateSet,
              updateIntervalSettings,
              setExerciseCompleted,
              finish: finishWorkout,
            }}
          />
        )}
        {view === 'history' && (
          <HistoryView
            workouts={history}
            online={online}
            routePath={pathname}
            editableWorkoutIds={
              new Set(
                serverWorkouts
                  .filter((workout) => workout.status === 'completed')
                  .map((workout) => workout.id),
              )
            }
            weightUnit={weightUnit}
            distanceUnit={distanceUnit}
            onNavigate={navigatePath}
            onSaveWorkout={saveHistoryWorkout}
            onDeleteWorkout={deleteHistoryWorkout}
          />
        )}
        {view === 'muscles' && <MusclesView muscles={muscles} />}
        {view === 'exercises' && (
          <ExercisesView
            online={online}
            muscles={muscles}
            exercises={exercises}
            workoutHistory={history}
            weightUnit={weightUnit}
            routePath={pathname}
            onNavigate={navigatePath}
            onRefresh={refreshOnlineReferences}
            onCommitted={commitExercise}
            onDeleteCommitted={commitExerciseDeletion}
            onError={setMessage}
          />
        )}
        {view === 'templates' && (
          <TemplatesView
            online={online}
            exercises={exercises}
            templates={templates}
            distanceUnit={distanceUnit}
            routePath={pathname}
            onNavigate={navigatePath}
            onRefresh={refreshOnlineReferences}
            onCommitted={commitTemplate}
            onDeleteCommitted={commitTemplateDeletion}
            onError={setMessage}
          />
        )}
        {view === 'settings' && (
          <SettingsView
            online={online}
            theme={theme}
            measurementSystem={measurementSystem}
            stretchingPoster={stretchingPoster}
            onToggleTheme={() =>
              setTheme((current) => (current === 'dark' ? 'light' : 'dark'))
            }
            onChangeMeasurementSystem={setMeasurementSystem}
            onChangeStretchingPoster={changeStretchingPoster}
          />
        )}
        {view === 'stretching' && (
          <StretchingView
            poster={stretchingPoster}
            onBack={() => navigate('workout')}
            onOpenSettings={() => navigate('settings')}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        <NavButton
          active={view === 'workout'}
          label="Workout"
          icon="●"
          href={pathForView('workout')}
          onClick={() => navigate('workout')}
        />
        <NavButton
          active={view === 'history'}
          label="History"
          icon="↗"
          href={pathForView('history')}
          onClick={() => navigate('history')}
        />
        <NavButton
          active={view === 'muscles'}
          label="Muscles"
          icon="◇"
          href={pathForView('muscles')}
          onClick={() => navigate('muscles')}
        />
        <NavButton
          active={view === 'exercises'}
          label="Exercises"
          icon="◆"
          href={pathForView('exercises')}
          onClick={() => navigate('exercises')}
        />
        <NavButton
          active={view === 'templates'}
          label="Templates"
          icon="▤"
          href={pathForView('templates')}
          onClick={() => navigate('templates')}
        />
        <NavButton
          active={view === 'settings'}
          label="Settings"
          icon="⚙"
          href={pathForView('settings')}
          onClick={() => navigate('settings')}
        />
      </nav>
    </div>
  );
}

function NavButton({
  active,
  label,
  icon,
  href,
  onClick,
}: {
  active: boolean;
  label: string;
  icon: string;
  href: string;
  onClick: () => void;
}) {
  return (
    <a
      aria-current={active ? 'page' : undefined}
      className={active ? 'active' : ''}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
    >
      <span>{icon}</span>
      {label}
    </a>
  );
}

function initialStretchingPoster(): ExerciseMedia | null {
  try {
    const cached = window.localStorage.getItem(STRETCHING_POSTER_STORAGE_KEY);
    return cached ? exerciseMediaSchema.parse(JSON.parse(cached)) : null;
  } catch {
    return null;
  }
}
