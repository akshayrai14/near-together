import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { createBlobStore } from '../storage.js';
import { fakeBlob } from './helpers/blob.js';

const dataDir = await mkdtemp(path.join(tmpdir(), 'near-browser-test-'));
const server = await createApp({ dataDir });
const pollingServer = await createApp({ store: createBlobStore(fakeBlob()), pollInterval: 250 });
pollingServer.listen(3108, 'localhost');
server.listen(3107, 'localhost');
async function cleanup() {
  server.closeConnections();
  pollingServer.closeConnections();
  await Promise.all([server, pollingServer].map(instance => new Promise(resolve => instance.close(resolve))));
  await rm(dataDir, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);
