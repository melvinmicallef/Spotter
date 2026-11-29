import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import type { Workout } from '@spotter/shared';

async function createPlan(request: APIRequestContext) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const name = `Session recovery ${suffix}`;
  const exerciseResponse = await request.post('/api/exercises', {
    data: { name, exerciseType: 'strength', muscles: [] },
  });
  expect(exerciseResponse.ok()).toBe(true);
  const exercise = (await exerciseResponse.json()) as { id: string };
  const templateResponse = await request.post('/api/templates', {
    data: {
      name: `Recovery plan ${suffix}`,
      isActive: true,
      exercises: [
        {
          exerciseId: exercise.id,
          dayOfWeek: new Date().getDay() || 7,
          targetSets: 1,
          targetReps: 8,
        },
      ],
    },
  });
  expect(templateResponse.ok()).toBe(true);
  return name;
}

async function localState(page: Page, name: string) {
  const state = await page.evaluate(async () => {
    const opening = indexedDB.open('spotter-v2');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    const read = <T>(store: string) =>
      new Promise<T[]>((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result as T[]);
        request.onerror = () => reject(request.error);
      });
    const [workouts, outbox] = await Promise.all([
      read<Workout>('workouts'),
      read<{ operationId: string }>('outbox'),
    ]);
    db.close();
    return { workouts, outbox };
  });
  return {
    ...state,
    workouts: state.workouts.filter((workout) =>
      workout.exercises.some((exercise) => exercise.exerciseName === name),
    ),
  };
}

for (const completed of [false, true]) {
  for (const appliedBeforeExpiry of [false, true]) {
    test(`${completed ? 'finished' : 'active'} offline workout recovers after expiry ${appliedBeforeExpiry ? 'with a lost acknowledgement' : 'before sync'}`, async ({
      page,
      request,
      context,
    }) => {
      const name = await createPlan(request);
      await page.goto('/workout');
      await page.evaluate(async () => navigator.serviceWorker.ready);
      await page.reload();
      await expect
        .poll(() =>
          page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
        )
        .toBe(true);
      await expect(
        page.getByRole('button', { name: 'Sync now', exact: true }),
      ).toBeEnabled();
      await context.setOffline(true);
      await page.getByRole('button', { name: "Start today's workout" }).click();
      await page.getByLabel(`${name} weight set 1`).fill('42.5');
      await page.getByLabel(`${name} repetitions set 1`).fill('9');
      if (completed) {
        await page
          .getByRole('button', { name: `Mark ${name} as completed` })
          .click();
        await page.getByRole('button', { name: 'Finish', exact: true }).click();
      }
      await expect
        .poll(
          async () =>
            (await localState(page, name)).workouts[0]?.exercises[0]?.sets[0]
              ?.reps,
        )
        .toBe(9);
      if (completed)
        await expect
          .poll(async () => (await localState(page, name)).workouts[0]?.status)
          .toBe('completed');
      const before = await localState(page, name);
      expect(before.outbox.length).toBeGreaterThan(0);
      const workoutId = before.workouts[0]!.id;

      let expired = true;
      let loginNavigations = 0;
      await page.route('**/api/**', async (route) => {
        if (!expired) return route.continue();
        expect(route.request().headers()['x-requested-with']).toBe(
          'XMLHttpRequest',
        );
        if (
          appliedBeforeExpiry &&
          new URL(route.request().url()).pathname === '/api/sync'
        ) {
          expect((await route.fetch()).ok()).toBe(true);
        }
        await route.fulfill({
          status: 401,
          contentType: 'text/html',
          body: '<html>Session expired</html>',
        });
      });
      await page.route('**/*spotter-login=1*', async (route) => {
        loginNavigations += 1;
        // A synthetic access-proxy page; no production session is touched.
        await route.fulfill({
          contentType: 'text/html',
          body: '<h1>Access sign in</h1><a href="/workout">Complete sign in</a>',
        });
      });
      await context.setOffline(false);
      await expect(
        page.getByRole('heading', { name: 'Access sign in' }),
      ).toBeVisible();
      expect(loginNavigations).toBe(1);
      const atLogin = await localState(page, name);
      expect(atLogin.workouts).toEqual(before.workouts);
      expect(atLogin.outbox.map((operation) => operation.operationId)).toEqual(
        before.outbox.map((operation) => operation.operationId),
      );

      // Closing/reloading on the login screen must leave the outbox intact.
      await page.reload();
      expect((await localState(page, name)).workouts).toEqual(before.workouts);
      expired = false;
      await page.getByRole('link', { name: 'Complete sign in' }).click();
      await expect
        .poll(async () => (await localState(page, name)).outbox.length)
        .toBe(0);
      await expect(page.locator('.status-bar')).toHaveClass(/online/);
      if (!completed) {
        await expect(page.getByLabel(`${name} weight set 1`)).toHaveValue(
          '42.5',
        );
        await expect(page.getByLabel(`${name} repetitions set 1`)).toHaveValue(
          '9',
        );
      }
      const response = await request.get('/api/workouts');
      const matching = ((await response.json()) as Workout[]).filter(
        (workout) => workout.id === workoutId,
      );
      expect(matching).toHaveLength(1);
      expect(matching[0]).toMatchObject({
        status: completed ? 'completed' : 'in_progress',
        exercises: [{ sets: [{ reps: 9, weight: 42.5 }] }],
      });
      await page.reload();
      await expect
        .poll(async () => (await localState(page, name)).outbox.length)
        .toBe(0);
      expect((await localState(page, name)).workouts[0]?.id).toBe(workoutId);
    });
  }
}

test('persistent expiry stops automatic redirects, permits offline work, and offers manual sign in', async ({
  page,
  request,
  context,
}) => {
  const name = await createPlan(request);
  await page.goto('/workout');
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  let loginNavigations = 0;
  await page.route('**/*spotter-login=1*', async (route) => {
    loginNavigations += 1;
    await route.continue();
  });
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 401, body: '' }),
  );
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeVisible();
  expect(loginNavigations).toBe(1);
  await expect(page).toHaveURL(/\/workout$/);
  await context.setOffline(true);
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await page.getByLabel(`${name} repetitions set 1`).fill('11');
  await expect
    .poll(
      async () =>
        (await localState(page, name)).workouts[0]?.exercises[0]?.sets[0]?.reps,
    )
    .toBe(11);
  await context.setOffline(false);
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeEnabled();
  expect(loginNavigations).toBe(1);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect.poll(() => loginNavigations).toBe(2);
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel(`${name} repetitions set 1`)).toHaveValue('11');
  expect((await localState(page, name)).outbox.length).toBeGreaterThan(0);
});

test('login waits for blocked local saves and changes queued while waiting', async ({
  page,
  request,
}) => {
  const name = await createPlan(request);
  await page.goto('/workout');
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await expect
    .poll(async () => (await localState(page, name)).outbox.length)
    .toBe(0);
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();

  let releaseExpiry!: () => void;
  const holdExpiry = new Promise<void>((resolve) => {
    releaseExpiry = resolve;
  });
  let requestHeld = false;
  let loginNavigations = 0;
  await page.route('**/api/reference*', async (route) => {
    requestHeld = true;
    await holdExpiry;
    await route.fulfill({ status: 401, body: '' });
  });
  await page.route('**/*spotter-login=1*', async (route) => {
    loginNavigations += 1;
    await route.fulfill({
      contentType: 'text/html',
      body: '<h1>Access sign in</h1>',
    });
  });
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect.poll(() => requestHeld).toBe(true);

  // Hold a real IndexedDB transaction open so subsequent workout writes wait.
  await page.evaluate(async () => {
    const opening = indexedDB.open('spotter-v2');
    const db = await new Promise<IDBDatabase>((resolve) => {
      opening.onsuccess = () => resolve(opening.result);
    });
    const tx = db.transaction('workouts', 'readwrite');
    const gate = { release: false };
    Object.assign(window, { workoutSaveGate: gate });
    const keepAlive = () => {
      const reading = tx.objectStore('workouts').get('synthetic-lock');
      reading.onsuccess = () => {
        if (!gate.release) keepAlive();
      };
    };
    keepAlive();
    tx.oncomplete = () => db.close();
  });

  try {
    await page.getByLabel(`${name} weight set 1`).fill('67.5');
    releaseExpiry();
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeVisible();
    expect(loginNavigations).toBe(0);
    await page.getByLabel(`${name} repetitions set 1`).fill('12');
    await page.evaluate(() => {
      (
        window as Window & { workoutSaveGate: { release: boolean } }
      ).workoutSaveGate.release = true;
    });
    await expect(
      page.getByRole('heading', { name: 'Access sign in' }),
    ).toBeVisible();
    expect(loginNavigations).toBe(1);
    const saved = await localState(page, name);
    expect(saved.workouts[0]?.exercises[0]?.sets[0]).toMatchObject({
      weight: 67.5,
      reps: 12,
    });
    expect(saved.outbox.length).toBeGreaterThan(0);
  } finally {
    releaseExpiry();
    await page
      .evaluate(() => {
        const gate = (
          window as Window & { workoutSaveGate?: { release: boolean } }
        ).workoutSaveGate;
        if (gate) gate.release = true;
      })
      .catch(() => {});
  }
});

test('a failed local save blocks login until the workout can be saved', async ({
  page,
  request,
  context,
}) => {
  const name = await createPlan(request);
  await page.goto('/workout');
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await expect
    .poll(async () => (await localState(page, name)).outbox.length)
    .toBe(0);
  await context.setOffline(true);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    Object.assign(window, { failWorkoutSave: true });
    IDBObjectStore.prototype.put = function (...args) {
      if (
        this.name === 'workouts' &&
        (window as Window & { failWorkoutSave: boolean }).failWorkoutSave
      ) {
        throw new DOMException(
          'Synthetic storage failure',
          'QuotaExceededError',
        );
      }
      return original.apply(this, args);
    };
  });
  await page.getByLabel(`${name} repetitions set 1`).fill('13');
  await expect(page.getByRole('alert')).toContainText('could not be saved');
  let loginNavigations = 0;
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 401, body: '' }),
  );
  await page.route('**/*spotter-login=1*', async (route) => {
    loginNavigations += 1;
    await route.fulfill({
      contentType: 'text/html',
      body: '<h1>Access sign in</h1>',
    });
  });
  await context.setOffline(false);
  await expect(page.getByRole('alert')).toContainText(
    'Unable to sign in until workout changes are saved',
  );
  expect(loginNavigations).toBe(0);
  await page.evaluate(() => {
    (window as Window & { failWorkoutSave: boolean }).failWorkoutSave = false;
  });
  await page.getByLabel(`${name} repetitions set 1`).fill('14');
  await expect(
    page.getByRole('heading', { name: 'Access sign in' }),
  ).toBeVisible();
  expect(loginNavigations).toBe(1);
  expect(
    (await localState(page, name)).workouts[0]?.exercises[0]?.sets[0]?.reps,
  ).toBe(14);
});

test('an offline cancellation survives login and removes the synchronized draft', async ({
  page,
  request,
  context,
}) => {
  const name = await createPlan(request);
  await page.goto('/workout');
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await expect
    .poll(async () => (await localState(page, name)).outbox.length)
    .toBe(0);
  const workoutId = (await localState(page, name)).workouts[0]!.id;
  await context.setOffline(true);
  await page
    .getByRole('button', { name: 'Cancel workout', exact: true })
    .click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel workout', exact: true })
    .click();
  await expect
    .poll(async () => (await localState(page, name)).workouts.length)
    .toBe(0);
  expect((await localState(page, name)).outbox.length).toBeGreaterThan(0);
  let expired = true;
  await page.route('**/api/**', async (route) => {
    if (!expired) return route.continue();
    await route.fulfill({ status: 401, body: '' });
  });
  await page.route('**/*spotter-login=1*', async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: '<h1>Access sign in</h1><a href="/workout">Complete sign in</a>',
    });
  });
  await context.setOffline(false);
  await expect(
    page.getByRole('heading', { name: 'Access sign in' }),
  ).toBeVisible();
  expect((await localState(page, name)).workouts).toEqual([]);
  expired = false;
  await page.getByRole('link', { name: 'Complete sign in' }).click();
  await expect
    .poll(async () => (await localState(page, name)).outbox.length)
    .toBe(0);
  const workouts = (await (
    await request.get('/api/workouts')
  ).json()) as Workout[];
  expect(workouts.some((workout) => workout.id === workoutId)).toBe(false);
  await expect(
    page.getByRole('button', { name: "Start today's workout" }),
  ).toBeEnabled();
});

test('a stale successful refresh cannot override a later authentication failure', async ({
  page,
}) => {
  await page.goto('/exercises/new');
  await page
    .getByLabel('Exercise name', { exact: true })
    .fill('Synthetic expired session');
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  // Keep the app visible so the state race can be checked after the 401.
  await page.evaluate(() =>
    sessionStorage.setItem('spotter-last-login-redirect', String(Date.now())),
  );
  let releaseRefresh!: () => void;
  const holdRefresh = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  let refreshHeld = false;
  await page.route('**/api/settings', async (route) => {
    const response = await route.fetch();
    refreshHeld = true;
    await holdRefresh;
    await route.fulfill({ response });
  });
  await page.route('**/api/exercises', (route) =>
    route.fulfill({ status: 401, body: '' }),
  );
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect.poll(() => refreshHeld).toBe(true);
  try {
    await page
      .getByRole('button', { name: 'Create exercise', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeVisible();
    releaseRefresh();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('.status-bar')).toHaveClass(/offline/);
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Create exercise', exact: true }),
    ).toBeDisabled();
  } finally {
    releaseRefresh();
  }
});

test('Back from a cancelled proxy login allows another sign-in attempt', async ({
  page,
  request,
}) => {
  await createPlan(request);
  await page.goto('/workout');
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  let loginNavigations = 0;
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 401, body: '' }),
  );
  await page.route('**/*spotter-login=1*', async (route) => {
    loginNavigations += 1;
    await route.fulfill({
      contentType: 'text/html',
      body: '<h1>Access sign in</h1>',
    });
  });
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Access sign in' }),
  ).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeVisible();
  // Exercise the restoration handler even when this browser reloads on Back.
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  );
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Access sign in' }),
  ).toBeVisible();
  expect(loginNavigations).toBe(2);
});
