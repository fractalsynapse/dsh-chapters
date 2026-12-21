# integration tests

Tests under `tests/integration/` exercise modules through real filesystem, git and stub-service
fixtures outside the browser. They run via `npm run test:integration`
(`node --test tests/integration/*.test.ts`); browser-level journeys live under `tests/e2e/`.
