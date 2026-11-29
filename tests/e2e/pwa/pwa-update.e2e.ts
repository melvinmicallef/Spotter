import { expect, test } from '@playwright/test';
import type { DayOfWeek } from '@spotter/shared';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { holdWorkoutWrites, releaseWorkoutWrites } from '../helpers/audit.js';

test('offers a waiting service-worker update without losing an active workout', async ({
  page,
  request,
}) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const exerciseName = `Update recovery ${suffix}`;
  const today = (new Date().getDay() || 7) as DayOfWeek;
  const exerciseResponse = await request.post('/api/exercises', {
    data: {
      name: exerciseName,
      exerciseType: 'strength',
      preparation: null,
      execution: null,
      comments: null,
      muscles: [],
    },
  });
  expect(exerciseResponse.ok()).toBe(true);
  const exercise = (await exerciseResponse.json()) as { id: string };

  const templateResponse = await request.post('/api/templates', {
    data: {
      name: `Update plan ${suffix}`,
      isActive: true,
      notes: null,
      exercises: [
        {
          exerciseId: exercise.id,
          dayOfWeek: today,
          notes: null,
          targetSets: 1,
          targetReps: 5,
          targetDurationSeconds: null,
          targetDistance: null,
          targetDistanceUnit: 'km',
        },
      ],
    },
  });
  expect(templateResponse.ok()).toBe(true);

  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);

  await page.getByRole('button', { name: "Start today's workout" }).click();
  await page.getByLabel(`${exerciseName} weight set 1`).fill('60');
  await page.getByLabel(`${exerciseName} repetitions set 1`).fill('5');

  const workerPath = resolve('apps/web/dist/sw.js');
  const existingWorker = await readFile(workerPath);
  try {
    await writeFile(
      workerPath,
      `
        self.addEventListener('install', () => {});
        self.addEventListener('activate', (event) => {
          event.waitUntil(self.clients.claim());
        });
        self.addEventListener('message', (event) => {
          if (event.data && event.data.type === 'SKIP_WAITING') {
            event.waitUntil(self.skipWaiting());
          }
        });
      `,
    );
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect
      .poll(() =>
        page.evaluate(async () =>
          Boolean((await navigator.serviceWorker.getRegistration())?.waiting),
        ),
      )
      .toBe(true);
    await expect(page.getByText('An update is ready.')).toBeVisible();
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      Object.assign(window, { auditFailSave: true });
      IDBObjectStore.prototype.put = function (...args) {
        if (
          this.name === 'workouts' &&
          (window as Window & { auditFailSave: boolean }).auditFailSave
        )
          throw new DOMException(
            'Synthetic write failure',
            'QuotaExceededError',
          );
        return original.apply(this, args);
      };
    });
    await page.getByLabel(`${exerciseName} weight set 1`).fill('64');
    await expect(
      page.getByRole('button', { name: 'Retry saving workout', exact: true }),
    ).toBeEnabled();
    await expect(page.locator('main > .notice')).toContainText(
      'could not be saved',
    );
    await page.getByRole('button', { name: 'Update now' }).click();
    await expect(page.locator('.update-banner [role="alert"]')).toContainText(
      'Save your workout changes before updating',
    );
    await page.evaluate(() => {
      (window as Window & { auditFailSave: boolean }).auditFailSave = false;
    });
    await holdWorkoutWrites(page);
    await page.getByLabel(`${exerciseName} weight set 1`).fill('66');
    await page.getByRole('button', { name: 'Update now' }).click();
    await expect(
      page.getByRole('button', { name: 'Update now' }),
    ).toBeDisabled();
    await expect(page.getByLabel(`${exerciseName} weight set 1`)).toHaveValue(
      '66',
    );
    const reloaded = page.waitForEvent('load');
    await releaseWorkoutWrites(page);
    await reloaded;

    await expect(page.getByLabel(`${exerciseName} weight set 1`)).toHaveValue(
      '66',
    );
    await expect(
      page.getByLabel(`${exerciseName} repetitions set 1`),
    ).toHaveValue('5');
    await expect(
      page.getByRole('heading', {
        name: new RegExp(`Update plan ${suffix}`),
      }),
    ).toBeVisible();
  } finally {
    await releaseWorkoutWrites(page).catch(() => {});
    await writeFile(workerPath, existingWorker);
  }
});
