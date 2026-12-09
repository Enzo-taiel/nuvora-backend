import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        'postgres://nuvora:nuvora_dev_password@127.0.0.1:55432/nuvora_test',
      DATABASE_POOL_MAX: '5',
      JWT_SECRET: 'test-secret-with-at-least-32-characters-ok',
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL_DAYS: '30',
      CORS_ORIGINS: 'http://localhost:3000',
      LOG_LEVEL: 'silent',
      ENABLE_DOCS: 'false',
      EXPOSE_AUTH_TOKENS: 'true',
      SEED_SUPERADMIN_EMAIL: 'admin@nuvora.test',
      SEED_SUPERADMIN_PASSWORD: 'superadmin123',
      SEED_SUPERADMIN_NAME: 'NUVORA Test'
    }
  }
});
