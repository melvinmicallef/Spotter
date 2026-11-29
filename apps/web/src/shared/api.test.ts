import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  api,
  authenticatedFetch,
  onAuthenticationRequired,
  REQUEST_TIMEOUT_MS,
  pauseRequestsForUpdate,
} from './api.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('proxy authentication', () => {
  it('pauses and aborts network requests during update activation and resumes safely', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        (_path, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      ),
    );
    const interrupted = expect(api.settings()).rejects.toMatchObject({
      name: 'AbortError',
    });
    const resume = pauseRequestsForUpdate();
    try {
      await interrupted;
      await expect(api.settings()).rejects.toMatchObject({
        code: 'UPDATE_IN_PROGRESS',
        status: 503,
      });
    } finally {
      resume();
      resume();
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ stretchingPoster: null })),
    );
    expect(await api.settings()).toEqual({ stretchingPoster: null });
  });

  it.each(['headers', 'body'])(
    'bounds a request stalled while reading %s',
    async (stage) => {
      vi.useFakeTimers();
      let signal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation((_path, init: RequestInit) => {
          signal = init.signal as AbortSignal;
          return stage === 'headers'
            ? new Promise(() => {})
            : Promise.resolve({
                ok: true,
                status: 200,
                json: () => new Promise(() => {}),
              });
        }),
      );
      const result = expect(api.settings()).rejects.toMatchObject({
        code: 'REQUEST_TIMEOUT',
        status: 408,
      });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
      await result;
      expect(signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('requests an explicit expiry response with same-origin credentials, including uploads', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.deleteExercise('exercise');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/exercises/exercise',
      expect.objectContaining({
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      }),
    );
    const media = {
      id: crypto.randomUUID(),
      kind: 'image',
      url: '/api/media/synthetic.png',
      mimeType: 'image/png',
      byteSize: 5,
      originalName: 'demo.png',
      createdAt: new Date().toISOString(),
    };
    fetchMock.mockResolvedValueOnce(Response.json(media));
    expect(
      await api.uploadImage(
        new File(['image'], 'demo.png', { type: 'image/png' }),
      ),
    ).toEqual(media);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'image/png',
        'X-File-Name': 'demo.png',
      },
    });
  });

  it.each([
    '',
    '<html>Session expired</html>',
    '{"error":{"code":"UNAUTHORIZED","message":"Expired"}}',
  ])('detects 401 regardless of proxy body: %s', async (body) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(body, { status: 401 })),
    );
    const listener = vi.fn();
    const unsubscribe = onAuthenticationRequired(listener);
    try {
      await expect(api.settings()).rejects.toMatchObject({
        code: 'AUTHENTICATION_REQUIRED',
        status: 401,
      });
      expect(listener).toHaveBeenCalledOnce();
      unsubscribe();
      await expect(api.workouts()).rejects.toMatchObject({ status: 401 });
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  it.each([400, 403, 429, 500, 502])(
    'does not treat status %s as expired authentication',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('', { status })),
      );
      const listener = vi.fn();
      const unsubscribe = onAuthenticationRequired(listener);
      try {
        await expect(api.settings()).rejects.toMatchObject({
          code: 'REQUEST_FAILED',
          status,
        });
        expect(listener).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    },
  );

  it('does not turn a network failure into an authentication redirect', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    );
    const listener = vi.fn();
    const unsubscribe = onAuthenticationRequired(listener);
    try {
      await expect(api.settings()).rejects.toThrow('Failed to fetch');
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('detects expiry during media prefetch without reading an image as JSON', async () => {
    const listener = vi.fn();
    const unsubscribe = onAuthenticationRequired(listener);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        new Response('synthetic-image', {
          headers: { 'Content-Type': 'image/png' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        authenticatedFetch('/api/media/synthetic.png'),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
      expect(listener).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      const response = await authenticatedFetch('/api/media/synthetic.png');
      expect(await response.text()).toBe('synthetic-image');
    } finally {
      unsubscribe();
    }
  });
});
