import { expect, it } from 'vitest';
import {
  preparePageNavigation,
  registerNavigationGuard,
} from './navigation-guard.js';

it('waits for local saves and refuses navigation after a failed save', async () => {
  let finish!: (value: boolean) => void;
  const unregister = registerNavigationGuard(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const pending = preparePageNavigation();
    finish(false);
    expect(await pending).toBe(false);
  } finally {
    unregister();
  }
  expect(await preparePageNavigation()).toBe(true);
});
