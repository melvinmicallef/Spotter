import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';
import { primaryMusclesOnly } from '@spotter/shared';

import type {
  Exercise,
  Muscle,
  SyncOperation,
  Workout,
  WorkoutTemplate,
} from '@spotter/shared';

import {
  completeWeekDay,
  parseWeekProgress,
  weekProgressMetadataKey,
  type WeekProgress,
} from '../workouts/schedule.js';

export type OutboxRecord = SyncOperation & {
  sequence: number;
  attempts: number;
  failure: OutboxFailure | null;
};

export interface OutboxFailure {
  classification: 'rejected' | 'transient';
  code: string;
  message: string;
  details?: unknown;
}

interface MetadataRecord {
  key: string;
  value: string | number;
}

interface SpotterDatabaseSchema extends DBSchema {
  workouts: {
    key: string;
    value: Workout;
    indexes: { 'by-status': Workout['status'] };
  };
  outbox: {
    key: string;
    value: OutboxRecord;
    indexes: { 'by-sequence': number };
  };
  muscles: { key: string; value: Muscle };
  exercises: { key: string; value: Exercise };
  templates: { key: string; value: WorkoutTemplate };
  metadata: { key: string; value: MetadataRecord };
}

let databasePromise: Promise<IDBPDatabase<SpotterDatabaseSchema>> | undefined;

export class ActiveWorkoutConflictError extends Error {
  constructor() {
    super(
      'Another workout is already active on this device. Resume that workout before starting another.',
    );
  }
}

function database() {
  databasePromise ??= openDB<SpotterDatabaseSchema>('spotter-v2', 2, {
    async upgrade(db, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        const workouts = db.createObjectStore('workouts', { keyPath: 'id' });
        workouts.createIndex('by-status', 'status');
        const outbox = db.createObjectStore('outbox', {
          keyPath: 'operationId',
        });
        outbox.createIndex('by-sequence', 'sequence', { unique: true });
        db.createObjectStore('muscles', { keyPath: 'id' });
        db.createObjectStore('exercises', { keyPath: 'id' });
        db.createObjectStore('templates', { keyPath: 'id' });
        db.createObjectStore('metadata', { keyPath: 'key' });
      }
      if (oldVersion < 2) {
        const exercises = transaction.objectStore('exercises');
        let cursor = await exercises.openCursor();
        while (cursor) {
          await cursor.update({
            ...cursor.value,
            muscles: primaryMusclesOnly(
              cursor.value.muscles,
            ) as Exercise['muscles'],
          });
          cursor = await cursor.continue();
        }
        await transaction.objectStore('metadata').delete('referenceRevision');
      }
    },
  }).catch((error: unknown) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

export const localRepository = {
  async saveWorkout(
    workout: Workout,
    completionWeekKey?: string,
  ): Promise<OutboxRecord> {
    const db = await database();
    const transaction = db.transaction(
      ['workouts', 'outbox', 'metadata'],
      'readwrite',
    );
    try {
      if (workout.status === 'in_progress') {
        const active = await transaction
          .objectStore('workouts')
          .index('by-status')
          .get('in_progress');
        if (active && active.id !== workout.id) {
          transaction.abort();
          await transaction.done.catch(() => {});
          throw new ActiveWorkoutConflictError();
        }
      }
      const metadata = transaction.objectStore('metadata');
      const counter = await metadata.get('nextOutboxSequence');
      const sequence =
        typeof counter?.value === 'number' ? counter.value : Date.now();
      const operation: OutboxRecord = {
        operationId: crypto.randomUUID(),
        kind: 'upsert_workout',
        createdAt: new Date().toISOString(),
        workout,
        sequence,
        attempts: 0,
        failure: null,
      };
      if (
        completionWeekKey &&
        workout.status === 'completed' &&
        workout.templateId &&
        workout.templateDay != null
      ) {
        const progressKey = weekProgressMetadataKey(
          workout.templateId,
          completionWeekKey,
        );
        const currentProgress = await metadata.get(progressKey);
        const nextProgress = completeWeekDay(
          parseWeekProgress(currentProgress?.value),
          workout.templateDay,
        );
        await metadata.put({
          key: progressKey,
          value: JSON.stringify(nextProgress),
        });
      }
      await Promise.all([
        transaction.objectStore('workouts').put(workout),
        transaction.objectStore('outbox').put(operation),
        metadata.put({ key: 'nextOutboxSequence', value: sequence + 1 }),
        transaction.done,
      ]);
      return operation;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        /* It may already have aborted. */
      }
      await transaction.done.catch(() => {});
      throw error;
    }
  },

  async activeWorkout(): Promise<Workout | undefined> {
    return (await database()).getFromIndex(
      'workouts',
      'by-status',
      'in_progress',
    );
  },

  async workouts(): Promise<Workout[]> {
    return (await database()).getAll('workouts');
  },

  async deleteWorkout(id: string): Promise<void> {
    const db = await database();
    const transaction = db.transaction(['workouts', 'outbox'], 'readwrite');
    const outbox = transaction.objectStore('outbox');
    const operations = await outbox.getAll();
    await Promise.all([
      transaction.objectStore('workouts').delete(id),
      ...operations
        .filter((operation) =>
          operation.kind === 'upsert_workout'
            ? operation.workout.id === id
            : operation.workoutId === id,
        )
        .map((operation) => outbox.delete(operation.operationId)),
    ]);
    await transaction.done;
  },

  async cancelWorkout(id: string): Promise<void> {
    const db = await database();
    const transaction = db.transaction(
      ['workouts', 'outbox', 'metadata'],
      'readwrite',
    );
    const outbox = transaction.objectStore('outbox');
    const metadata = transaction.objectStore('metadata');
    const operations = await outbox.getAll();
    const counter = await metadata.get('nextOutboxSequence');
    const sequence =
      typeof counter?.value === 'number' ? counter.value : Date.now();
    const operation: OutboxRecord = {
      operationId: crypto.randomUUID(),
      kind: 'delete_workout',
      createdAt: new Date().toISOString(),
      workoutId: id,
      sequence,
      attempts: 0,
      failure: null,
    };
    await Promise.all([
      transaction.objectStore('workouts').delete(id),
      ...operations
        .filter(
          (candidate) =>
            candidate.kind === 'upsert_workout' && candidate.workout.id === id,
        )
        .map((candidate) => outbox.delete(candidate.operationId)),
      outbox.put(operation),
      metadata.put({ key: 'nextOutboxSequence', value: sequence + 1 }),
      transaction.done,
    ]);
  },

  async outbox(limit = 50): Promise<OutboxRecord[]> {
    const records = await (
      await database()
    ).getAllFromIndex('outbox', 'by-sequence');
    return records.slice(0, limit);
  },

  async acknowledge(operationId: string): Promise<void> {
    await (await database()).delete('outbox', operationId);
  },

  async fail(operationId: string, failure: OutboxFailure): Promise<void> {
    const db = await database();
    const transaction = db.transaction('outbox', 'readwrite');
    const record = await transaction.store.get(operationId);
    if (record)
      await transaction.store.put({
        ...record,
        attempts: record.attempts + 1,
        failure,
      });
    await transaction.done;
  },

  async cacheWorkouts(workouts: Workout[]): Promise<void> {
    const db = await database();
    const transaction = db.transaction(['workouts', 'outbox'], 'readwrite');
    const pendingIds = new Set(
      (await transaction.objectStore('outbox').getAll()).map((record) =>
        record.kind === 'upsert_workout' ? record.workout.id : record.workoutId,
      ),
    );
    for (const workout of workouts) {
      if (workout.status !== 'completed' || pendingIds.has(workout.id))
        continue;
      const existing = await transaction
        .objectStore('workouts')
        .get(workout.id);
      if (
        !existing ||
        Date.parse(existing.updatedAt) <= Date.parse(workout.updatedAt)
      ) {
        await transaction.objectStore('workouts').put(workout);
      }
    }
    await transaction.done;
  },

  async cacheExercise(exercise: Exercise) {
    await (await database()).put('exercises', exercise);
  },

  async removeCachedExercise(id: string) {
    await (await database()).delete('exercises', id);
  },

  async cacheTemplate(template: WorkoutTemplate) {
    const db = await database();
    const transaction = db.transaction('templates', 'readwrite');
    if (template.isActive) {
      for (const existing of await transaction.store.getAll()) {
        if (existing.id !== template.id && existing.isActive)
          await transaction.store.put({
            ...existing,
            isActive: false,
            activeSince: null,
          });
      }
    }
    await transaction.store.put(template);
    await transaction.done;
  },

  async removeCachedTemplate(id: string) {
    await (await database()).delete('templates', id);
  },

  async referenceRevision(): Promise<number | undefined> {
    const result = await (
      await database()
    ).get('metadata', 'referenceRevision');
    return typeof result?.value === 'number' ? result.value : undefined;
  },

  async replaceReferences(
    revision: number,
    muscles: Muscle[],
    exercises: Exercise[],
    templates: WorkoutTemplate[],
  ): Promise<void> {
    const db = await database();
    const transaction = db.transaction(
      ['muscles', 'exercises', 'templates', 'metadata'],
      'readwrite',
    );
    await Promise.all([
      transaction.objectStore('muscles').clear(),
      transaction.objectStore('exercises').clear(),
      transaction.objectStore('templates').clear(),
    ]);
    for (const muscle of muscles)
      await transaction.objectStore('muscles').put(muscle);
    for (const exercise of exercises)
      await transaction.objectStore('exercises').put(exercise);
    for (const template of templates)
      await transaction.objectStore('templates').put(template);
    await transaction
      .objectStore('metadata')
      .put({ key: 'referenceRevision', value: revision });
    await transaction.done;
  },

  async references() {
    const db = await database();
    const [muscles, exercises, templates] = await Promise.all([
      db.getAll('muscles'),
      db.getAll('exercises'),
      db.getAll('templates'),
    ]);
    return { muscles, exercises, templates };
  },

  async weekProgress(
    templateId: string,
    weekKey: string,
  ): Promise<WeekProgress> {
    const record = await (
      await database()
    ).get('metadata', weekProgressMetadataKey(templateId, weekKey));
    return parseWeekProgress(record?.value);
  },

  async saveWeekProgress(
    templateId: string,
    weekKey: string,
    progress: WeekProgress,
  ): Promise<void> {
    const key = weekProgressMetadataKey(templateId, weekKey);
    await (
      await database()
    ).put('metadata', {
      key,
      value: JSON.stringify(progress),
    });
  },

  async resetConnectionForTests() {
    const db = await databasePromise;
    db?.close();
    databasePromise = undefined;
  },
};
