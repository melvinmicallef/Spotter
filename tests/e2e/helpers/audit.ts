import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { workoutSchema } from '@spotter/shared';
import type { Workout } from '@spotter/shared';

export async function seedPlan(
  request: APIRequestContext,
  options: { day?: number; cardio?: boolean; interval?: boolean } = {},
) {
  const name = `Audit exercise ${crypto.randomUUID().slice(0, 8)}`;
  const exerciseResponse = await request.post('/api/exercises', {
    data: {
      name,
      exerciseType: options.cardio ? 'cardio' : 'strength',
      muscles: [],
    },
  });
  expect(exerciseResponse.ok()).toBe(true);
  const exercise = (await exerciseResponse.json()) as { id: string };
  const day = options.day ?? (new Date().getDay() || 7);
  const templateResponse = await request.post('/api/templates', {
    data: {
      name: `Audit plan ${crypto.randomUUID().slice(0, 8)}`,
      isActive: true,
      exercises: [
        {
          exerciseId: exercise.id,
          dayOfWeek: day,
          targetSets: options.cardio ? null : 1,
          targetReps: options.cardio ? null : 5,
          cardioMode: options.interval ? 'interval' : 'duration',
        },
      ],
    },
  });
  expect(templateResponse.ok()).toBe(true);
  const template = (await templateResponse.json()) as {
    id: string;
    name: string;
  };
  return { name, exercise, template, day };
}

export async function readLocal(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open('spotter-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = <T>(store: string) =>
      new Promise<T[]>((resolve, reject) => {
        const reading = database.transaction(store).objectStore(store).getAll();
        reading.onsuccess = () => resolve(reading.result as T[]);
        reading.onerror = () => reject(reading.error);
      });
    const [workouts, outbox] = await Promise.all([
      read<Workout>('workouts'),
      read<{ operationId: string }>('outbox'),
    ]);
    database.close();
    return { workouts, outbox };
  });
}

export async function seedHistory(request: APIRequestContext) {
  const now = new Date().toISOString();
  const workout = workoutSchema.parse({
    id: crypto.randomUUID(),
    templateId: null,
    name: `Audit history ${crypto.randomUUID().slice(0, 8)}`,
    status: 'completed',
    startedAt: now,
    completedAt: now,
    notes: null,
    updatedAt: now,
    exercises: [
      {
        id: crypto.randomUUID(),
        exerciseId: null,
        exerciseName: 'Audit history press',
        exerciseType: 'strength',
        position: 0,
        notes: null,
        targetSets: null,
        targetReps: null,
        completed: true,
        sets: [
          {
            id: crypto.randomUUID(),
            position: 0,
            reps: 5,
            weight: 40,
            weightUnit: 'kg',
            notes: null,
            completed: true,
          },
        ],
      },
    ],
  });
  const response = await request.post('/api/sync', {
    data: {
      operations: [
        {
          operationId: crypto.randomUUID(),
          kind: 'upsert_workout',
          createdAt: now,
          workout,
        },
      ],
    },
  });
  expect(response.ok()).toBe(true);
  return workout;
}

export async function holdWorkoutWrites(page: Page) {
  await page.evaluate(async () => {
    const opening = indexedDB.open('spotter-v2');
    const db = await new Promise<IDBDatabase>((resolve) => {
      opening.onsuccess = () => resolve(opening.result);
    });
    const transaction = db.transaction('workouts', 'readwrite');
    const gate = { release: false };
    Object.assign(window, { auditSaveGate: gate });
    const hold = () => {
      const request = transaction.objectStore('workouts').get('synthetic-lock');
      request.onsuccess = () => {
        if (!gate.release) hold();
      };
    };
    hold();
    transaction.oncomplete = () => db.close();
  });
}

export async function releaseWorkoutWrites(page: Page) {
  await page.evaluate(() => {
    const gate = (window as Window & { auditSaveGate?: { release: boolean } })
      .auditSaveGate;
    if (gate) gate.release = true;
  });
}
