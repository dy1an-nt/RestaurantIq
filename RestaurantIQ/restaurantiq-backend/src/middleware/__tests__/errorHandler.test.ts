import express, { Request, Response } from 'express';
import 'express-async-errors';
import request from 'supertest';
import { ApiError, errorHandler } from '../errorHandler';

const buildApp = () => {
  const app = express();
  app.get('/db-failure', async (_req: Request, _res: Response) => {
    throw new ApiError(500, 'Failed to fetch alerts', {
      cause: { code: '08006', message: 'FATAL: connection failure to db host' },
    });
  });
  app.get('/not-found', async () => {
    throw new ApiError(404, 'Alert not found');
  });
  app.get('/hidden-500', async () => {
    throw new ApiError(500, 'Token table unreadable', { expose: false });
  });
  app.get('/raw-error', async () => {
    throw new Error('relation "restaurants" does not exist');
  });
  app.use(errorHandler);
  return app;
};

describe('errorHandler with ApiError', () => {
  const originalEnv = process.env.NODE_ENV;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    errorSpy.mockRestore();
  });

  it('renders a thrown async ApiError in the standard envelope with its client message', async () => {
    process.env.NODE_ENV = 'production';
    const res = await request(buildApp()).get('/db-failure');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ data: null, error: 'Failed to fetch alerts' });
    expect(JSON.stringify(res.body)).not.toContain('connection failure');
  });

  it('logs the underlying cause server-side', async () => {
    process.env.NODE_ENV = 'production';
    await request(buildApp()).get('/db-failure');

    const logged = JSON.parse(errorSpy.mock.calls[0][0] as string);
    expect(logged).toMatchObject({
      event: 'REQUEST_ERROR',
      status: 500,
      message: 'Failed to fetch alerts',
      cause: 'FATAL: connection failure to db host',
    });
  });

  it('keeps 4xx messages', async () => {
    process.env.NODE_ENV = 'production';
    const res = await request(buildApp()).get('/not-found');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ data: null, error: 'Alert not found' });
  });

  it('sends the generic message for expose: false and for a raw Error in production', async () => {
    process.env.NODE_ENV = 'production';
    const hidden = await request(buildApp()).get('/hidden-500');
    const raw = await request(buildApp()).get('/raw-error');

    expect(hidden.body).toEqual({ data: null, error: 'Internal server error' });
    expect(raw.status).toBe(500);
    expect(raw.body).toEqual({ data: null, error: 'Internal server error' });
  });
});
