import 'fake-indexeddb/auto';

import { deleteDB } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Workout } from '@spotter/shared';

import { localRepository } from './db.js';
import { drainOutbox, refreshReferences } from './sync.js';
import { api } from '../../shared/api.js';

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await localRepository.resetConnectionForTests();
  await deleteDB('spotter-v2');
});

describe('outbox synchronization', () => {
  it.each(['missing', 'unsubmitted', 'duplicate'] as const)(
    'keeps all pending operations when an acknowledgement is %s',
    async (kind) => {
      const first = await localRepository.saveWorkout(exampleWorkout());
      const second = await localRepository.saveWorkout(exampleWorkout());
      const result = {
        operationId:
          kind === 'unsubmitted' ? second.operationId : first.operationId,
        status: 'applied',
      };
      const fetchMock = vi.fn().mockResolvedValue(
        Response.json({
          results:
            kind === 'missing'
              ? []
              : kind === 'duplicate'
                ? [result, result]
                : [result],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      expect(await drainOutbox()).toMatchObject({
        pending: 2,
        retryAfterMs: 1000,
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(
        (await localRepository.outbox()).map((entry) => entry.operationId),
      ).toEqual([first.operationId, second.operationId]);
    },
  );

  it('keeps reference data usable when optional Cache API access fails', async () => {
    vi.spyOn(api, 'reference').mockResolvedValue({
      revision: 1,
      changed: true,
      muscles: [],
      exercises: [],
      templates: [],
    });
    vi.stubGlobal('caches', {
      open: vi.fn().mockRejectedValue(new Error('Cache unavailable')),
    });
    expect(await refreshReferences()).toEqual({
      muscles: [],
      exercises: [],
      templates: [],
    });
    expect(await localRepository.referenceRevision()).toBe(1);
  });

  it('serializes overlapping reference pulls so stale responses cannot replace newer data', async () => {
    let release!: (value: Awaited<ReturnType<typeof api.reference>>) => void;
    const reference = vi
      .spyOn(api, 'reference')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValueOnce({
        revision: 2,
        changed: true,
        muscles: [],
        exercises: [],
        templates: [],
      });
    const first = refreshReferences();
    const second = refreshReferences();
    await vi.waitFor(() => expect(reference).toHaveBeenCalledTimes(1));
    release({
      revision: 1,
      changed: true,
      muscles: [],
      exercises: [],
      templates: [],
    });
    await Promise.all([first, second]);
    expect(reference).toHaveBeenNthCalledWith(2, 1);
    expect(await localRepository.referenceRevision()).toBe(2);
  });

  it('removes only acknowledged operations', async () => {
    const operation = await localRepository.saveWorkout(exampleWorkout());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            results: [
              { operationId: operation.operationId, status: 'applied' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    expect(await drainOutbox()).toEqual({
      pending: 0,
      error: null,
      failures: [],
      retryAfterMs: null,
    });
    expect(await localRepository.outbox()).toHaveLength(0);
  });

  it('synchronizes workout cancellation tombstones', async () => {
    const workout = exampleWorkout();
    await localRepository.saveWorkout(workout);
    await localRepository.cancelWorkout(workout.id);
    const cancellation = (await localRepository.outbox())[0];
    expect(cancellation?.kind).toBe('delete_workout');
    if (cancellation?.kind !== 'delete_workout') return;

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            { operationId: cancellation.operationId, status: 'applied' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    expect(await drainOutbox()).toMatchObject({ pending: 0, error: null });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      body: JSON.stringify({
        operations: [
          {
            operationId: cancellation.operationId,
            kind: 'delete_workout',
            createdAt: cancellation.createdAt,
            workoutId: workout.id,
          },
        ],
      }),
    });
  });

  it('keeps rejected operations with a visible error', async () => {
    const operation = await localRepository.saveWorkout(exampleWorkout());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            results: [
              {
                operationId: operation.operationId,
                status: 'rejected',
                error: {
                  code: 'INVALID_WORKOUT',
                  message: 'Workout is invalid',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    expect(await drainOutbox()).toEqual({
      pending: 1,
      error: 'Workout is invalid',
      failures: [
        {
          classification: 'rejected',
          code: 'INVALID_WORKOUT',
          message: 'Workout is invalid',
          details: undefined,
        },
      ],
      retryAfterMs: null,
    });
    expect((await localRepository.outbox())[0]?.failure?.message).toBe(
      'Workout is invalid',
    );
  });

  it('classifies network failures for automatic backoff', async () => {
    await localRepository.saveWorkout(exampleWorkout());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Network unavailable')),
    );

    expect(await drainOutbox()).toEqual({
      pending: 1,
      error: 'Network unavailable',
      failures: [
        {
          classification: 'transient',
          code: 'NETWORK_ERROR',
          message: 'Network unavailable',
          details: undefined,
        },
      ],
      retryAfterMs: 1_000,
    });
    expect((await localRepository.outbox())[0]?.attempts).toBe(1);
  });

  it('does not retry client validation failures as network errors', async () => {
    await localRepository.saveWorkout(exampleWorkout());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'VALIDATION_ERROR', message: 'Invalid batch' },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const result = await drainOutbox();
    expect(result.retryAfterMs).toBeNull();
    expect(result.failures[0]?.classification).toBe('rejected');
    expect((await localRepository.outbox())[0]?.failure?.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('retains every operation on expiry and drains them after signing in', async () => {
    const first = await localRepository.saveWorkout(exampleWorkout());
    const second = await localRepository.saveWorkout(exampleWorkout());
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('Session expired', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const expired = await drainOutbox();
    expect(expired).toMatchObject({ pending: 2, retryAfterMs: null });
    expect(expired.failures[0]).toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
      classification: 'rejected',
    });
    expect(
      (await localRepository.outbox()).map((record) => record.operationId),
    ).toEqual([first.operationId, second.operationId]);

    fetchMock.mockImplementation(async (_path, init: RequestInit) => {
      const batch = JSON.parse(init.body as string) as {
        operations: Array<{ operationId: string }>;
      };
      return Response.json({
        results: batch.operations.map(({ operationId }) => ({
          operationId,
          status: 'applied',
        })),
      });
    });
    expect(await drainOutbox()).toMatchObject({ pending: 0, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps cancellation pending on expiry and acknowledges its retry', async () => {
    const workout = exampleWorkout();
    await localRepository.saveWorkout(workout);
    await localRepository.cancelWorkout(workout.id);
    const cancellation = (await localRepository.outbox())[0]!;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    expect(await drainOutbox()).toMatchObject({
      pending: 1,
      retryAfterMs: null,
    });
    expect((await localRepository.outbox())[0]).toMatchObject({
      operationId: cancellation.operationId,
      kind: 'delete_workout',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          results: [
            { operationId: cancellation.operationId, status: 'duplicate' },
          ],
        }),
      ),
    );
    expect(await drainOutbox()).toMatchObject({ pending: 0, error: null });
    expect(await localRepository.workouts()).toEqual([]);
  });

  it('resumes at the first unacknowledged operation when expiry interrupts a drain', async () => {
    const first = await localRepository.saveWorkout(exampleWorkout());
    const second = await localRepository.saveWorkout(exampleWorkout());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          results: [{ operationId: first.operationId, status: 'applied' }],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await drainOutbox()).toMatchObject({
      pending: 1,
      retryAfterMs: null,
    });
    expect(
      (await localRepository.outbox()).map((record) => record.operationId),
    ).toEqual([second.operationId]);
    fetchMock.mockResolvedValueOnce(
      Response.json({
        results: [{ operationId: second.operationId, status: 'applied' }],
      }),
    );
    expect(await drainOutbox()).toMatchObject({ pending: 0, error: null });
    const replay = JSON.parse(fetchMock.mock.calls[2]?.[1].body as string) as {
      operations: Array<{ operationId: string }>;
    };
    expect(replay.operations.map((operation) => operation.operationId)).toEqual(
      [second.operationId],
    );
  });
});

function exampleWorkout(): Workout {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    templateId: null,
    templateDay: null,
    name: 'Workout',
    status: 'completed',
    startedAt: now,
    completedAt: now,
    notes: null,
    updatedAt: now,
    exercises: [],
  };
}
