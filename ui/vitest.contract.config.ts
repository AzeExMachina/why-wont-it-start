import { defineConfig } from 'vitest/config';

// Contract tests (docs/testing.md, ADR-0006): the production command builders run through NodeCliGateway against a
// real Docker and the demo stack, in Node. `npm run test:contract`; `npm test` doesn't run them.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['contract/**/*.contract.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // The reporter otherwise shows console output for failed tests only, and would hide why the suite skipped itself.
    silent: false,
  },
});
