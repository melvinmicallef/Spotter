import {
  appSettingsInputSchema,
  appSettingsSchema,
  apiErrorSchema,
  completedWorkoutEditSchema,
  exerciseSchema,
  exerciseMediaSchema,
  referenceDataSchema,
  syncResponseSchema,
  workoutSchema,
  workoutTemplateSchema,
} from '@spotter/shared';
import type {
  AppSettings,
  AppSettingsInput,
  CompletedWorkoutEdit,
  Exercise,
  ExerciseInput,
  ExerciseMedia,
  ReferenceData,
  SyncBatch,
  SyncResponse,
  Workout,
  WorkoutTemplate,
  WorkoutTemplateInput,
} from '@spotter/shared';

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

const authenticationListeners = new Set<() => void>();
const activeRequests = new Set<AbortController>();
let pausedRequests = 0;

export function pauseRequestsForUpdate() {
  pausedRequests += 1;
  for (const request of activeRequests) request.abort();
  let resumed = false;
  return () => {
    if (!resumed) {
      resumed = true;
      pausedRequests -= 1;
    }
  };
}

export function onAuthenticationRequired(listener: () => void) {
  authenticationListeners.add(listener);
  return () => {
    authenticationListeners.delete(listener);
  };
}

export async function authenticatedFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return requestResponse(path, init, async (response) => response);
}

export const REQUEST_TIMEOUT_MS = 30_000;

async function requestResponse<T>(
  path: string,
  init: RequestInit | undefined,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  if (pausedRequests > 0)
    throw new ApiClientError(
      'UPDATE_IN_PROGRESS',
      'Server requests are paused while the app updates. Saved workout changes remain pending.',
      503,
    );
  const controller = new AbortController();
  activeRequests.add(controller);
  const abort = () => controller.abort(init?.signal?.reason);
  if (init?.signal?.aborted) abort();
  else init?.signal?.addEventListener('abort', abort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(
        new ApiClientError(
          'REQUEST_TIMEOUT',
          'The server took too long to respond. Your saved workout changes will retry.',
          408,
        ),
      );
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      deadline,
      (async () => {
        const response = await fetch(path, {
          ...init,
          signal: controller.signal,
          credentials: 'same-origin',
          headers: {
            // Cloudflare Access returns 401 instead of a cross-origin login redirect.
            'X-Requested-With': 'XMLHttpRequest',
            ...(typeof init?.body === 'string'
              ? { 'Content-Type': 'application/json' }
              : {}),
            ...init?.headers,
          },
        });
        if (response.status === 401) {
          for (const listener of authenticationListeners) listener();
          throw new ApiClientError(
            'AUTHENTICATION_REQUIRED',
            'Your session expired. Sign in to reconnect.',
            401,
          );
        }
        return read(response);
      })(),
    ]);
  } finally {
    activeRequests.delete(controller);
    clearTimeout(timeout);
    init?.signal?.removeEventListener('abort', abort);
  }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  return requestResponse(`/api${path}`, init, async (response) => {
    if (!response.ok) {
      const body = apiErrorSchema.safeParse(
        await response.json().catch(() => ({})),
      );
      throw new ApiClientError(
        body.success ? body.data.error.code : 'REQUEST_FAILED',
        body.success
          ? body.data.error.message
          : `Request failed (${response.status})`,
        response.status,
        body.success ? body.data.error.details : undefined,
      );
    }
    return response.status === 204 ? undefined : response.json();
  });
}

export const api = {
  async settings(): Promise<AppSettings> {
    return appSettingsSchema.parse(await request('/settings'));
  },
  async updateSettings(input: AppSettingsInput): Promise<AppSettings> {
    return appSettingsSchema.parse(
      await request('/settings', {
        method: 'PUT',
        body: JSON.stringify(appSettingsInputSchema.parse(input)),
      }),
    );
  },
  async reference(cursor?: number): Promise<ReferenceData> {
    return referenceDataSchema.parse(
      await request(`/reference${cursor == null ? '' : `?cursor=${cursor}`}`),
    );
  },
  async workouts(): Promise<Workout[]> {
    return workoutSchema.array().parse(await request('/workouts'));
  },
  async deleteWorkout(id: string): Promise<void> {
    await request(`/workouts/${id}`, { method: 'DELETE' });
  },
  async updateCompletedWorkout(
    id: string,
    input: CompletedWorkoutEdit,
  ): Promise<Workout> {
    return workoutSchema.parse(
      await request(`/workouts/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(completedWorkoutEditSchema.parse(input)),
      }),
    );
  },
  async sync(batch: SyncBatch): Promise<SyncResponse> {
    return syncResponseSchema.parse(
      await request('/sync', { method: 'POST', body: JSON.stringify(batch) }),
    );
  },
  async createExercise(input: ExerciseInput): Promise<Exercise> {
    return exerciseSchema.parse(
      await request('/exercises', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    );
  },
  async updateExercise(id: string, input: ExerciseInput): Promise<Exercise> {
    return exerciseSchema.parse(
      await request(`/exercises/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    );
  },
  async deleteExercise(id: string): Promise<void> {
    await request(`/exercises/${id}`, { method: 'DELETE' });
  },
  async uploadImage(file: File): Promise<ExerciseMedia> {
    return exerciseMediaSchema.parse(
      await request('/media/image', {
        method: 'POST',
        headers: {
          'Content-Type': file.type,
          'X-File-Name': file.name,
        },
        body: file,
      }),
    );
  },
  async deleteMedia(id: string): Promise<void> {
    await request(`/media/${id}`, { method: 'DELETE' });
  },
  async createTemplate(input: WorkoutTemplateInput): Promise<WorkoutTemplate> {
    return workoutTemplateSchema.parse(
      await request('/templates', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    );
  },
  async updateTemplate(
    id: string,
    input: WorkoutTemplateInput,
  ): Promise<WorkoutTemplate> {
    return workoutTemplateSchema.parse(
      await request(`/templates/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    );
  },
  async duplicateTemplate(id: string): Promise<WorkoutTemplate> {
    return workoutTemplateSchema.parse(
      await request(`/templates/${id}/duplicate`, { method: 'POST' }),
    );
  },
  async deleteTemplate(id: string): Promise<void> {
    await request(`/templates/${id}`, { method: 'DELETE' });
  },
};
