/**
 * Tests that need a real local Postgres. Kept out of `npm test` because CI has
 * no database. Run with `npm run test:db`.
 * @type {import('ts-jest').JestConfigWithTsJest}
 */
module.exports = {
  ...require('./jest.config'),
  testMatch: ['**/__tests__/**/*.dbtest.ts'],
};
