/**
 * `@dogpark/api/testing`: what route tests and the webapp's own tests use to run the API
 * in process: the harness, the in-memory `ServiceIndex` (the executable spec of the Postgres one),
 * a fake media service and a logger that keeps its lines. Not for production code.
 */

export { createHarness, HARNESS_INDEX_FACTORY, TEST_COMMUNITY, TEST_ORIGIN, type Harness, type HarnessIndexFactory, type RequestOptions, type TestResponse, type TestUser } from './harness.ts';
export { createMemoryIndex, type MemoryIndex } from './memory-index.ts';
export { createFakeMedia, type FakeMedia } from './fake-media.ts';
export { createFakeCommunities, type DirectoryChange, type FakeCommunities } from './fake-communities.ts';
export { createMemoryLogger } from '../logger.ts';
