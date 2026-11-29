import { afterEach, describe, expect, it } from 'vitest';
import {
  exerciseInputSchema,
  workoutSchema,
  workoutTemplateInputSchema,
  workoutTemplateSchema,
} from '@spotter/shared';
import type { Workout } from '@spotter/shared';

import { openDatabase } from './database.js';
import { SpotterStore } from './store.js';

const stores: SpotterStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function store() {
  const value = new SpotterStore(openDatabase(':memory:'));
  stores.push(value);
  return value;
}
function workout(updatedAt: string): Workout {
  return {
    id: crypto.randomUUID(),
    templateId: null,
    templateDay: null,
    name: 'Offset workout',
    status: 'in_progress',
    startedAt: updatedAt,
    completedAt: null,
    notes: null,
    updatedAt,
    exercises: [],
  };
}

describe('audit persistence regressions', () => {
  it('bounds duplicate template names and keeps repeated copies unique', () => {
    const database = store();
    const original = database.createTemplate(
      workoutTemplateInputSchema.parse({ name: 'T'.repeat(100) }),
    );
    const first = database.duplicateTemplate(original.id);
    const second = database.duplicateTemplate(original.id);
    expect(workoutTemplateSchema.safeParse(first).success).toBe(true);
    expect(workoutTemplateSchema.safeParse(second).success).toBe(true);
    expect(first.name).not.toBe(second.name);
    expect(first.name).toMatch(/ copy$/);
    expect(second.name).toMatch(/ copy 2$/);
  });

  it('compares snapshot instants across accepted timestamp offsets', () => {
    const database = store();
    const initial = workout('2026-11-29T11:00:00+02:00');
    for (const snapshot of [
      initial,
      { ...initial, name: 'Newer snapshot', updatedAt: '2026-11-29T10:00:00Z' },
    ]) {
      database.applySyncOperation({
        operationId: crypto.randomUUID(),
        kind: 'upsert_workout',
        createdAt: snapshot.updatedAt,
        workout: workoutSchema.parse(snapshot),
      });
    }
    expect(database.getWorkout(initial.id).name).toBe('Newer snapshot');
  });

  it('does not permit a new interval-to-strength type conflict in a template', () => {
    const database = store();
    const exercise = database.createExercise(
      exerciseInputSchema.parse({ name: 'Intervals', exerciseType: 'cardio' }),
    );
    database.createTemplate(
      workoutTemplateInputSchema.parse({
        name: 'Intervals plan',
        exercises: [
          { exerciseId: exercise.id, dayOfWeek: 1, cardioMode: 'interval' },
        ],
      }),
    );
    expect(() =>
      database.updateExercise(
        exercise.id,
        exerciseInputSchema.parse({
          name: exercise.name,
          exerciseType: 'strength',
        }),
      ),
    ).toThrow();
  });
});
