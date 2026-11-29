import { expect, test } from '@playwright/test';
import type { Workout } from '@spotter/shared';
import { readLocal, seedHistory, seedPlan } from '../helpers/audit.js';

test('renders a cached active workout while server requests remain stalled', async ({
  page,
  request,
  context,
}) => {
  const { name } = await seedPlan(request);
  await page.goto('/workout');
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.reload();
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await context.setOffline(true);
  await page.getByLabel(`${name} weight set 1`).fill('55');
  await page.getByLabel(`${name} repetitions set 1`).fill('10');
  await expect
    .poll(
      async () =>
        (await readLocal(page)).workouts.find((workout) =>
          workout.exercises.some((exercise) => exercise.exerciseName === name),
        )?.exercises[0]?.sets[0]?.reps,
    )
    .toBe(10);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  await page.route('**/api/**', async (route) => {
    held += 1;
    await gate;
    await route.abort().catch(() => {});
  });
  try {
    await context.setOffline(false);
    await page.reload();
    await expect(page.getByLabel(`${name} weight set 1`)).toHaveValue('55');
    await expect(page.getByLabel(`${name} repetitions set 1`)).toHaveValue(
      '10',
    );
    expect(held).toBeGreaterThan(0);
    expect((await readLocal(page)).outbox.length).toBeGreaterThan(0);
  } finally {
    release();
  }
});

test('optional preference storage failure does not stop the app', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Synthetic denial', 'SecurityError');
      },
    }),
  );
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/settings');
  await expect(page.getByLabel('Measurement system')).toHaveValue('metric');
  await page.getByLabel('Measurement system').selectOption('imperial');
  await expect(page.getByLabel('Measurement system')).toHaveValue('imperial');
  await page.getByRole('button', { name: /Switch to .* mode/ }).click();
  expect(errors).toEqual([]);
});

test('a failed first IndexedDB open offers recovery without resetting browser data', async ({
  page,
  request,
}) => {
  const { template } = await seedPlan(request);
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    let first = true;
    IDBFactory.prototype.open = function (...args) {
      if (first) {
        first = false;
        throw new DOMException('Synthetic open failure', 'UnknownError');
      }
      return open.apply(this, args);
    };
  });
  await page.goto('/workout');
  await expect(page.getByRole('alert')).toContainText(
    'Local workout data could not be opened',
  );
  await page.getByRole('button', { name: 'Retry opening local data' }).click();
  await expect(
    page.getByRole('heading', { name: template.name }),
  ).toBeVisible();
});

test('invalid offline numbers cannot poison synchronization', async ({
  page,
  request,
  context,
}) => {
  const { name } = await seedPlan(request);
  await page.goto('/workout');
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await context.setOffline(true);
  await page.getByLabel(`${name} weight set 1`).fill('42.5');
  await page.getByLabel(`${name} repetitions set 1`).fill('5');
  await expect
    .poll(
      async () =>
        (await readLocal(page)).workouts.find((workout) =>
          workout.exercises.some((exercise) => exercise.exerciseName === name),
        )?.exercises[0]?.sets[0]?.reps,
    )
    .toBe(5);
  for (const invalid of ['1.5', '-1', '10000']) {
    await page.getByLabel(`${name} repetitions set 1`).fill(invalid);
    await expect(page.getByLabel(`${name} repetitions set 1`)).toHaveValue('5');
  }
  await page.getByLabel(`${name} weight set 1`).fill('100001');
  await expect(page.getByLabel(`${name} weight set 1`)).toHaveValue('42.5');
  expect(
    (await readLocal(page)).workouts.find((workout) =>
      workout.exercises.some((exercise) => exercise.exerciseName === name),
    )?.exercises[0]?.sets[0],
  ).toMatchObject({ reps: 5, weight: 42.5 });
  await context.setOffline(false);
  await expect.poll(async () => (await readLocal(page)).outbox.length).toBe(0);
});

test('two tabs can start only one active workout on the same device', async ({
  page,
  request,
  context,
}) => {
  await seedPlan(request);
  await page.goto('/workout');
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.reload();
  const second = await context.newPage();
  await second.goto('/workout');
  await expect(
    page.getByRole('button', { name: "Start today's workout" }),
  ).toBeEnabled();
  await expect(
    second.getByRole('button', { name: "Start today's workout" }),
  ).toBeEnabled();
  await context.setOffline(true);
  await Promise.all(
    [page, second].map((tab) =>
      tab.getByRole('button', { name: "Start today's workout" }).click(),
    ),
  );
  await expect
    .poll(
      async () =>
        (await readLocal(page)).workouts.filter(
          (workout) => workout.status === 'in_progress',
        ).length,
    )
    .toBe(1);
  await expect.poll(async () => (await readLocal(page)).outbox.length).toBe(1);
  await expect(
    page.getByRole('button', { name: 'Cancel workout', exact: true }),
  ).toBeVisible();
  await expect(
    second.getByRole('button', { name: 'Cancel workout', exact: true }),
  ).toBeVisible();
});

test('server history and confirmed edits remain available after an offline reload', async ({
  page,
  request,
  context,
}) => {
  const workout = await seedHistory(request);
  await page.goto(`/history/${workout.id}`);
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await expect(
    page.getByRole('button', { name: 'Edit workout', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Edit workout', exact: true }).click();
  await page.getByLabel('Audit history press weight set 1 (kg)').fill('77.25');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.locator('.history-exercise')).toContainText('77.25 kg');
  await expect
    .poll(
      async () =>
        (await readLocal(page)).workouts.find(
          (entry) => entry.id === workout.id,
        )?.exercises[0]?.sets[0]?.weight,
    )
    .toBe(77.25);
  expect((await readLocal(page)).outbox).toEqual([]);
  const current = (await (
    await request.get(`/api/workouts/${workout.id}`)
  ).json()) as Workout;
  const refreshed = await request.patch(`/api/workouts/${workout.id}`, {
    data: {
      exercises: current.exercises.map((exercise) => ({
        id: exercise.id,
        sets: exercise.sets.map((set) => ({
          id: set.id,
          reps: set.reps,
          weight: 88,
          weightUnit: set.weightUnit,
          durationSeconds: set.durationSeconds,
          distance: set.distance,
          distanceUnit: set.distanceUnit,
        })),
      })),
    },
  });
  expect(refreshed.ok()).toBe(true);
  await page.getByRole('button', { name: 'Sync now', exact: true }).click();
  await expect(page.locator('.history-exercise')).toContainText('88 kg');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.history-exercise')).toContainText('88 kg');
  await expect(
    page.getByRole('button', { name: 'Edit workout', exact: true }),
  ).toBeDisabled();
});

test('history editing is locked while its acknowledged save response is held', async ({
  page,
  request,
  context,
}) => {
  const workout = await seedHistory(request);
  await page.goto(`/history/${workout.id}`);
  await expect(
    page.getByRole('button', { name: 'Edit workout', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Edit workout', exact: true }).click();
  const weight = page.getByLabel('Audit history press weight set 1 (kg)');
  await weight.fill('62.5');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let committed = false;
  await page.route(`**/api/workouts/${workout.id}`, async (route) => {
    const response = await route.fetch();
    committed = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click();
    await expect.poll(() => committed).toBe(true);
    await expect(weight).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Saving…', exact: true }),
    ).toBeDisabled();
    await context.setOffline(true);
    release();
    await expect(page.locator('.history-exercise')).toContainText('62.5 kg');
    await expect(
      page.getByRole('button', { name: 'Edit workout', exact: true }),
    ).toBeDisabled();
  } finally {
    release();
  }
});

for (const catalogue of ['exercises', 'templates'] as const) {
  test(`acknowledged ${catalogue} creation survives a failed refresh and offline reload`, async ({
    page,
    context,
  }) => {
    await page.goto(`/${catalogue}/new`);
    await page.evaluate(async () => navigator.serviceWorker.ready);
    await expect(
      page.getByRole('button', { name: 'Sync now', exact: true }),
    ).toBeEnabled();
    const name = `Audit committed ${catalogue} ${crypto.randomUUID().slice(0, 8)}`;
    await page
      .getByLabel(
        catalogue === 'exercises' ? 'Exercise name' : 'Template name',
        { exact: true },
      )
      .fill(name);
    await page.route('**/api/reference*', (route) =>
      route.abort('connectionfailed'),
    );
    await page
      .getByRole('button', {
        name: catalogue === 'exercises' ? 'Create exercise' : 'Create template',
        exact: true,
      })
      .click();
    await expect(
      page.getByRole('heading', { name, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Saved, but');
    await context.setOffline(true);
    await page.reload();
    await expect(
      page.getByRole('heading', { name, exact: true }),
    ).toBeVisible();
  });
}

test('a failed finish retains its snapshot and can be explicitly saved again', async ({
  page,
  request,
  context,
}) => {
  const { name } = await seedPlan(request);
  await page.goto('/workout');
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await page.getByLabel(`${name} weight set 1`).fill('45');
  await page.getByLabel(`${name} repetitions set 1`).fill('6');
  await page.getByRole('button', { name: `Mark ${name} as completed` }).click();
  await expect.poll(async () => (await readLocal(page)).outbox.length).toBe(0);
  await context.setOffline(true);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { failAuditFinish: true });
    IDBObjectStore.prototype.put = function (...args) {
      if (
        this.name === 'workouts' &&
        (window as Window & { failAuditFinish: boolean }).failAuditFinish
      )
        throw new DOMException(
          'Synthetic finish write failure',
          'QuotaExceededError',
        );
      return put.apply(this, args);
    };
  });
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Retry saving workout', exact: true }),
  ).toBeEnabled();
  const stored = (await readLocal(page)).workouts.find((workout) =>
    workout.exercises.some((exercise) => exercise.exerciseName === name),
  )!;
  expect(stored.status).toBe('in_progress');
  await expect(
    page.getByRole('button', { name: "Start today's workout" }),
  ).toBeDisabled();
  await page.evaluate(() => {
    (window as Window & { failAuditFinish: boolean }).failAuditFinish = false;
  });
  await page
    .getByRole('button', { name: 'Retry saving workout', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Retry saving workout', exact: true }),
  ).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await readLocal(page)).workouts.find(
          (workout) => workout.id === stored.id,
        )?.status,
    )
    .toBe('completed');
  await context.setOffline(false);
  await expect.poll(async () => (await readLocal(page)).outbox.length).toBe(0);
  const workouts = (await (
    await request.get('/api/workouts')
  ).json()) as Array<{ id: string; status: string }>;
  expect(workouts.find((workout) => workout.id === stored.id)?.status).toBe(
    'completed',
  );
});
