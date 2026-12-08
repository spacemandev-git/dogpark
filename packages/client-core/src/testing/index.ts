/** Test doubles for client-core and the apps built on it. Not for production code. */

export { FakeServer, FakeRealtimeClient, type FakeTables, type FakeServerOptions } from './fake-realtime.ts';
export { createFakePlatform, fakeFile, type FakePlatform, type FakeHttpHandler, type FakeHttpReply } from './fake-platform.ts';
export { FakeBackend, API_BASE, type FakePerson } from './fake-backend.ts';
