// Loads the TypeScript tracker worker (the child runs with the tsx loader). Used by excel-host.test.ts
// to stand in for the built out/main/tracker-worker.js behind a fake Electron utilityProcess.
await import('../../../../src/main/tracker/worker.ts');
