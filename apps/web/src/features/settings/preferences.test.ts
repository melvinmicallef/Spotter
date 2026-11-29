import { afterEach, expect, it, vi } from 'vitest';
import {
  initialMeasurementSystem,
  applyMeasurementSystem,
} from './measurement-system.js';
import { applyTheme, initialTheme } from './theme.js';

afterEach(() => vi.unstubAllGlobals());

it('keeps optional preferences usable when local storage reads and writes fail', () => {
  const element = {
    dataset: {} as { theme?: string },
    style: {} as { colorScheme?: string },
  };
  vi.stubGlobal('document', {
    documentElement: element,
    querySelector: () => null,
  });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('Denied');
    },
    setItem: () => {
      throw new Error('Quota');
    },
  });
  expect(initialMeasurementSystem()).toBe('metric');
  expect(initialTheme()).toBe('light');
  expect(() => applyMeasurementSystem('imperial')).not.toThrow();
  expect(() => applyTheme('dark')).not.toThrow();
  expect(element.dataset.theme).toBe('dark');
});
