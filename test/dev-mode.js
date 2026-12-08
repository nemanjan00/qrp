// Import FIRST (before qrp) to load the core in dev mode from source: the
// build defines __QRP_DEV__, unbuilt source reads this global.
globalThis.__QRP_DEV__ = true;
