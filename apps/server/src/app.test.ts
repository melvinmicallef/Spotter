import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { once } from 'node:events';

import { createApp } from './app.js';
import type { AppConfig } from './config.js';

const config: AppConfig = {
  NODE_ENV: 'test',
  PORT: 3000,
  DATABASE_PATH: ':memory:',
  MEDIA_PATH: './data/test-media',
  APP_VERSION: '0.1.0',
  GIT_COMMIT: 'test',
};

describe('service endpoints', () => {
  it('survives trailing bytes after a compressed JSON request body', async () => {
    const app = createApp(config, { isDatabaseReady: () => true });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Test server has no port');
      const base = `http://127.0.0.1:${address.port}`;
      const body = Buffer.concat([
        gzipSync(Buffer.from('{"synthetic":true}')),
        Buffer.from('trailing bytes'),
      ]);
      const response = await fetch(`${base}/api/missing`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
        },
        body,
      });
      expect([400, 404]).toContain(response.status);
      await response.arrayBuffer();
      expect((await fetch(`${base}/api/health`)).status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('returns a client error for malformed JSON without echoing its contents', async () => {
    const app = createApp(config, { isDatabaseReady: () => true });
    const response = await request(app)
      .post('/api/exercises')
      .set('Content-Type', 'application/json')
      .send('{"synthetic":')
      .expect(400);
    expect(response.body).toEqual({
      error: {
        code: 'INVALID_JSON',
        message: 'The request body must contain valid JSON',
      },
    });
  });

  it('serves routes while distinguishing missing static assets', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'spotter-static-test-'));
    try {
      writeFileSync(
        join(directory, 'index.html'),
        '<html>Test app shell</html>',
      );
      const app = createApp(
        { ...config, WEB_DIST_PATH: directory },
        { isDatabaseReady: () => true },
      );
      await request(app)
        .get('/workout')
        .expect(200)
        .expect('Content-Type', /html/);
      for (const path of [
        '/assets/missing.js',
        '/assets/missing.css',
        '/missing.png',
        '/manifest.webmanifest',
      ]) {
        const response = await request(app).get(path).expect(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('reports health and version', async () => {
    const app = createApp(config, { isDatabaseReady: () => true });
    await request(app)
      .get('/api/health')
      .expect(200)
      .expect('Content-Type', /json/);
    const version = await request(app).get('/api/version').expect(200);
    expect(version.body).toEqual({
      name: 'spotter',
      version: '0.1.0',
      commit: 'test',
    });
  });

  it('distinguishes readiness failures and unknown API routes', async () => {
    const app = createApp(config, { isDatabaseReady: () => false });
    await request(app).get('/api/health').expect(503);
    await request(app).get('/api/missing').expect(404);
  });
});
