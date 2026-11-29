import { expect, test } from '@playwright/test';
import { seedPlan } from '../helpers/audit.js';

test.use({ timezoneId: 'Europe/Malta' });

test('a workout finished after Monday midnight completes its day in the new week', async ({
  page,
  request,
  context,
}) => {
  const { name } = await seedPlan(request, { day: 7 });
  await page.clock.install({ time: new Date('2026-11-29T22:59:00Z') });
  await page.goto('/workout');
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.reload();
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await context.setOffline(true);
  await page.getByLabel(`${name} weight set 1`).fill('40');
  await page.getByLabel(`${name} repetitions set 1`).fill('5');
  await page.clock.fastForward(120_000);
  await page.getByRole('button', { name: `Mark ${name} as completed` }).click();
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Sunday (Workout) Done', exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Sunday (Workout) Done', exact: true }),
  ).toBeVisible();
});

for (const kind of ['confirmation', 'picker', 'swap'] as const) {
  test(`${kind} dialog contains keyboard focus and restores its trigger`, async ({
    page,
    request,
  }) => {
    const { template } = await seedPlan(request);
    await page.goto(
      kind === 'confirmation' ? '/workout' : `/templates/${template.id}/edit`,
    );
    if (kind === 'confirmation')
      await page.getByRole('button', { name: "Start today's workout" }).click();
    const trigger = page.getByRole('button', {
      name:
        kind === 'confirmation'
          ? 'Cancel workout'
          : kind === 'picker'
            ? 'Add exercise to Monday'
            : 'Swap workout days',
      exact: true,
    });
    await trigger.click();
    const dialog = page.getByRole(
      kind === 'confirmation' ? 'alertdialog' : 'dialog',
    );
    await expect(dialog).toBeVisible();
    for (let index = 0; index < 14; index += 1) {
      expect(
        await dialog.evaluate((element) =>
          element.contains(document.activeElement),
        ),
      ).toBe(true);
      await page.keyboard.press(index % 3 === 0 ? 'Shift+Tab' : 'Tab');
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}

test('poster drops respect offline state and serialize an upload already in progress', async ({
  page,
  request,
  context,
}) => {
  await request.put('/api/settings', { data: { stretchingPosterId: null } });
  await page.goto('/settings');
  await expect(
    page.getByRole('button', { name: 'Sync now', exact: true }),
  ).toBeEnabled();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let uploads = 0;
  await page.route('**/api/media/image', async (route) => {
    uploads += 1;
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  const transfer = await page.evaluateHandle(
    (bytes) => {
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(bytes)], 'audit-poster.png', {
          type: 'image/png',
        }),
      );
      return data;
    },
    Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    ),
  );
  try {
    await context.setOffline(true);
    await page
      .locator('.exercise-image-dropzone')
      .dispatchEvent('drop', { dataTransfer: transfer });
    expect(uploads).toBe(0);
    await context.setOffline(false);
    await expect(page.locator('.exercise-image-dropzone')).toBeEnabled();
    await page
      .locator('.exercise-image-dropzone')
      .dispatchEvent('drop', { dataTransfer: transfer });
    await expect.poll(() => uploads).toBe(1);
    await page
      .locator('.exercise-image-dropzone')
      .dispatchEvent('drop', { dataTransfer: transfer });
    expect(uploads).toBe(1);
    release();
    await expect(
      page.getByRole('img', { name: 'Current stretching poster' }),
    ).toBeVisible();
    expect(uploads).toBe(1);
  } finally {
    release();
    await request.put('/api/settings', { data: { stretchingPosterId: null } });
    await transfer.dispose();
  }
});

test('interval navigation releases audio resources while preserving its recovery checkpoint', async ({
  page,
  request,
}) => {
  await seedPlan(request, { cardio: true, interval: true });
  await page.addInitScript(() => {
    Object.assign(window, { auditAudioCloses: 0 });
    class TestAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      resume() {
        return Promise.resolve();
      }
      close() {
        this.state = 'closed';
        (window as Window & { auditAudioCloses: number }).auditAudioCloses += 1;
        return Promise.resolve();
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { value: 0 },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
    }
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: TestAudioContext,
    });
  });
  await page.goto('/workout');
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await page
    .getByRole('button', { name: 'Start interval timer', exact: true })
    .click();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { auditAudioCloses: number }).auditAudioCloses,
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).some((key) =>
        key.startsWith('spotter-interval-timer:'),
      ),
    ),
  ).toBe(true);
  await page.getByRole('link', { name: 'Workout' }).click();
  await expect(
    page.getByRole('button', { name: 'Pause', exact: true }),
  ).toBeVisible();
});

test('an interval plan cannot start when its resulting work duration exceeds the supported limit', async ({
  page,
  request,
}) => {
  const { name } = await seedPlan(request, { cardio: true, interval: true });
  await page.goto('/workout');
  await page.getByRole('button', { name: "Start today's workout" }).click();
  await page
    .getByLabel(`${name} work time minutes`, { exact: true })
    .fill('10079');
  await expect(
    page.getByRole('button', { name: 'Start interval timer', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText(
    'cannot exceed seven days',
  );
  await page.getByLabel(`${name} interval iterations`).fill('1');
  await expect(
    page.getByRole('button', { name: 'Start interval timer', exact: true }),
  ).toBeEnabled();
});
