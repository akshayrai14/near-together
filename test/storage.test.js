import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlobPreconditionFailedError } from '@vercel/blob';
import { createBlobStore } from '../storage.js';
import { fakeBlob } from './helpers/blob.js';

test('independent Blob stores merge simultaneous member changes instead of losing one', async () => {
  const sdk = fakeBlob();
  const first = createBlobStore(sdk);
  const second = createBlobStore(sdk);
  await first.create({ id: 'pair', members: [{ id: 'red' }, { id: 'yellow' }] });
  await Promise.all([
    first.update('pair', room => { room.members[0].sharing = true; }),
    second.update('pair', room => { room.members[1].sharing = true; }),
  ]);
  const room = await first.read('pair');
  assert.deepEqual(room.members.map(member => member.sharing), [true, true]);
  assert.equal(room.version, 3);
});

test('read-only and unchanged Blob operations do not spend writes or bump map versions', async () => {
  const sdk = fakeBlob();
  const store = createBlobStore(sdk);
  await store.create({ id: 'pair', members: [] });
  const result = await store.update('pair', () => 'unchanged');
  assert.equal(result.value, 'unchanged');
  assert.equal((await store.read('pair')).version, 1);
  assert.equal(sdk.writes, 1);
  assert.equal(await store.read('missing'), undefined);
});

test('persistent Blob conflicts fail visibly without overwriting newer state', async () => {
  const sdk = fakeBlob();
  await createBlobStore(sdk).create({ id: 'pair', members: [] });
  let attempts = 0;
  const store = createBlobStore({ ...sdk, putBlob: async () => { attempts++; throw new BlobPreconditionFailedError(); } });
  await assert.rejects(store.update('pair', room => { room.members.push({ id: 'yellow' }); }), { status: 503 });
  assert.equal(attempts, 5);
  assert.deepEqual((await store.read('pair')).members, []);
});

test('Blob outages and corrupt room files are not treated as missing or successful saves', async () => {
  const sdk = fakeBlob();
  const broken = new Error('Storage unavailable');
  await assert.rejects(createBlobStore({ ...sdk, getBlob: async () => { throw broken; } }).read('pair'), broken);
  await createBlobStore(sdk).create({ id: 'pair', members: [] });
  let attempts = 0;
  const store = createBlobStore({ ...sdk, putBlob: async () => { attempts++; throw broken; } });
  await assert.rejects(store.update('pair', room => { room.members.push({ id: 'yellow' }); }), broken);
  assert.equal(attempts, 1);
  sdk.files.set('rooms/pair.json', { body: '{broken', etag: 'corrupt' });
  await assert.rejects(store.read('pair'), SyntaxError);
});
