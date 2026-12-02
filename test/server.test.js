import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.js';
import { createBlobStore } from '../storage.js';
import { fakeBlob } from './helpers/blob.js';

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'near-together-test-'));
  let server;
  let base;
  async function start() {
    server = await createApp({ dataDir, ...options });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    server.closeConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await start();
  t.after(async () => { await stop(); await rm(dataDir, { recursive: true, force: true }); });
  async function request(url, { data, cookie, headers = {}, raw } = {}) {
    const response = await fetch(`${base}${url}`, {
      method: data !== undefined || raw !== undefined ? 'POST' : 'GET',
      headers: { ...(data !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      ...(data !== undefined || raw !== undefined ? { body: raw ?? JSON.stringify(data) } : {}),
    });
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], headers: response.headers, body: await response.json() };
  }
  async function create() {
    const red = await request('/api/rooms', { data: {} });
    return { ...red, url: `/api/rooms/${red.body.roomId}` };
  }
  return { request, create, dataDir, restart: async () => { await stop(); await start(); }, base: () => base };
}

const fix = (timestamp = Date.now(), latitude = 12.9716, longitude = 77.5946) => ({ latitude, longitude, accuracy: 18, timestamp });

test('separate serverless instances share one private map and atomically claim the yellow seat', async t => {
  const sdk = fakeBlob();
  const first = await fixture(t, { store: createBlobStore(sdk), secureCookies: true });
  const second = await fixture(t, { store: createBlobStore(sdk), secureCookies: true });
  const red = await first.create();
  assert.match(red.headers.get('set-cookie'), /; Secure/);
  assert.equal(red.body.sync.mode, 'poll');
  const claims = await Promise.all([first, second, first].map(server => server.request(`${red.url}/join`, { data: { invite: red.body.invite } })));
  assert.deepEqual(claims.map(result => result.status).sort(), [200, 409, 409]);
  const yellow = claims.find(result => result.status === 200);
  await Promise.all([
    first.request(`${red.url}/location`, { cookie: red.cookie, data: fix() }),
    second.request(`${red.url}/location`, { cookie: yellow.cookie, data: fix(Date.now(), 28.6139, 77.209) }),
  ]);
  const saved = await second.request(red.url, { cookie: red.cookie });
  assert.deepEqual(saved.body.members.map(member => member.location.latitude), [12.9716, 28.6139]);
  assert.equal(saved.body.members.length, 2);
  assert.equal((await second.request(red.url)).status, 401);
  assert.equal((await first.request(`${red.url}/events`, { cookie: red.cookie })).status, 404);
  await first.restart();
  assert.equal((await first.request(red.url, { cookie: yellow.cookie })).body.you, 'yellow');
});

test('map page permits origin-only tile identification without exposing room links', async t => {
  const f = await fixture(t);
  const response = await fetch(f.base());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(response.headers.get('content-security-policy'), /img-src 'self' data: https:\/\/tile\.openstreetmap\.org;/);
  await response.text();
});

for (const mode of ['file', 'blob']) {
  test(`${mode}: only person one can replace yellow, invalidating the old browser and invite`, async t => {
    const f = await fixture(t, mode === 'blob' ? { store: createBlobStore(fakeBlob()) } : {});
    const red = await f.create();
    const originalInvite = red.body.invite;
    const yellow = await f.request(`${red.url}/join`, { data: { invite: originalInvite } });
    await f.request(`${red.url}/location`, { cookie: red.cookie, data: fix() });
    await f.request(`${red.url}/location`, { cookie: yellow.cookie, data: fix(Date.now(), 28.6139, 77.209) });
    assert.equal((await f.request(`${red.url}/reset`, { cookie: yellow.cookie, data: {} })).status, 403);
    assert.equal((await f.request(`${red.url}/reset`, { data: {} })).status, 401);
    const reset = await f.request(`${red.url}/reset`, { cookie: red.cookie, data: {} });
    assert.equal(reset.body.members.length, 1);
    assert.equal(reset.body.members[0].location.latitude, 12.9716);
    assert.notEqual(reset.body.invite, originalInvite);
    assert.equal((await f.request(red.url, { cookie: yellow.cookie })).status, 401);
    assert.equal((await f.request(`${red.url}/location`, { cookie: yellow.cookie, data: fix() })).status, 401);
    assert.equal((await f.request(`${red.url}/join`, { data: { invite: originalInvite } })).status, 403);
    const replacement = await f.request(`${red.url}/join`, { data: { invite: reset.body.invite } });
    assert.equal(replacement.body.you, 'yellow');
    assert.equal(replacement.body.members[1].location, null);
    assert.equal(replacement.body.members[1].permissionConfirmedAt, null);
    assert.notEqual(replacement.cookie, yellow.cookie);
    assert.equal((await f.request(red.url, { cookie: yellow.cookie })).status, 401);
    const again = await f.request(`${red.url}/reset`, { cookie: red.cookie, data: {} });
    assert.equal((await f.request(`${red.url}/join`, { data: { invite: again.body.invite } })).body.you, 'yellow');
    assert.equal((await f.request(red.url, { cookie: replacement.cookie })).status, 401);
  });
}

test('creates red, admits yellow once, blocks a third browser and uninvited reads', async t => {
  const f = await fixture(t);
  const red = await f.create();
  assert.equal(red.status, 201);
  assert.equal(red.body.you, 'red');
  assert.match(red.headers.get('set-cookie'), /HttpOnly; SameSite=Lax.*Max-Age=34560000/);
  assert.equal((await f.request(red.url)).status, 401);
  assert.equal((await f.request(`${red.url}/join`, { data: { invite: 'wrong' } })).status, 403);
  const yellow = await f.request(`${red.url}/join`, { data: { invite: red.body.invite } });
  assert.equal(yellow.body.you, 'yellow');
  assert.equal(yellow.body.members.length, 2);
  assert.equal(yellow.body.invite, null);
  assert.equal((await f.request(`${red.url}/join`, { data: { invite: red.body.invite } })).status, 409);
  assert.equal((await f.request(red.url, { cookie: red.cookie })).body.invite, null);
  assert.equal((await f.request(red.url, { cookie: yellow.cookie })).body.you, 'yellow');
  assert.equal(JSON.stringify(yellow.body).includes('tokenHash'), false);
});

test('concurrent invite claims cannot exceed two seats', async t => {
  const f = await fixture(t);
  const red = await f.create();
  const results = await Promise.all([1, 2, 3].map(() => f.request(`${red.url}/join`, { data: { invite: red.body.invite } })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409, 409]);
  assert.equal((await f.request(red.url, { cookie: red.cookie })).body.members.length, 2);
});

test('pair creation validates request bodies and malformed headers without server errors', async t => {
  const f = await fixture(t);
  for (const raw of ['{broken', 'null', '[]']) assert.equal((await f.request('/api/rooms', { raw })).status, 400);
  assert.equal((await f.request('/api/rooms', { raw: JSON.stringify({ text: 'x'.repeat(9000) }) })).status, 413);
  assert.equal((await f.request('/api/rooms', { data: {}, headers: { 'Content-Type': 'application/jsonp' } })).status, 415);
  assert.equal((await f.request('/api/rooms', { data: {}, headers: { Origin: 'not-a-url' } })).status, 403);
  assert.equal((await f.request('/api/rooms', { data: {}, headers: { 'Content-Type': 'Application/JSON; charset=utf-8' } })).status, 201);
});

test('opening own invite retains red and leaves yellow available', async t => {
  const f = await fixture(t);
  const red = await f.create();
  const sameBrowser = await f.request(`${red.url}/join`, { cookie: red.cookie, data: { invite: red.body.invite } });
  assert.equal(sameBrowser.body.you, 'red');
  assert.equal(sameBrowser.body.members.length, 1);
  assert.equal(sameBrowser.cookie, undefined);
});

test('each person owns their updates; permission and latest location survive a server restart', async t => {
  const f = await fixture(t);
  const red = await f.create();
  const yellow = await f.request(`${red.url}/join`, { data: { invite: red.body.invite } });
  const permission = await f.request(`${red.url}/permission`, { cookie: red.cookie, data: { newGrant: true } });
  const confirmedAt = permission.body.members[0].permissionConfirmedAt;
  const grantedAt = permission.body.members[0].permissionGrantedAt;
  assert.ok(confirmedAt);
  assert.ok(grantedAt);
  await f.request(`${red.url}/permission`, { cookie: red.cookie, data: {} });
  const position = fix();
  await f.request(`${red.url}/location`, { cookie: red.cookie, data: position });
  await f.request(`${red.url}/location`, { cookie: yellow.cookie, data: fix(position.timestamp, 28.6139, 77.209) });
  const paused = await f.request(`${red.url}/sharing`, { cookie: red.cookie, data: { enabled: false } });
  assert.equal(paused.body.members[0].sharing, false);
  assert.equal(paused.body.members[0].location.latitude, position.latitude);
  await f.restart();
  const saved = await f.request(red.url, { cookie: red.cookie });
  assert.equal(saved.body.you, 'red');
  assert.ok(saved.body.members[0].permissionConfirmedAt >= confirmedAt);
  assert.equal(saved.body.members[0].permissionGrantedAt, grantedAt);
  assert.equal(saved.body.members[0].location.timestamp, position.timestamp);
  assert.equal(saved.body.members[1].location.latitude, 28.6139);
  const db = await readFile(path.join(f.dataDir, 'rooms.json'), 'utf8');
  assert.equal(db.includes(red.cookie.split('=')[1]), false);
});

test('stale fixes never overwrite a newer measured position', async t => {
  const f = await fixture(t);
  const red = await f.create();
  const now = Date.now();
  await f.request(`${red.url}/location`, { cookie: red.cookie, data: fix(now) });
  const older = await f.request(`${red.url}/location`, { cookie: red.cookie, data: fix(now - 60_000, 0, 0) });
  assert.equal(older.body.members[0].location.timestamp, now);
  assert.equal(older.body.members[0].location.latitude, 12.9716);
});

test('rejects invalid coordinates, times, bodies, and unauthenticated writes', async t => {
  const f = await fixture(t);
  const red = await f.create();
  const invalid = [null, [], { ...fix(), latitude: 91 }, { ...fix(), longitude: -181 }, { ...fix(), accuracy: -1 }, { ...fix(), timestamp: Date.now() + 120_000 }, { ...fix(), latitude: '12' }];
  for (const data of invalid) assert.equal((await f.request(`${red.url}/location`, { cookie: red.cookie, data })).status, 400);
  assert.equal((await f.request(`${red.url}/location`, { cookie: red.cookie, raw: '{broken' })).status, 400);
  assert.equal((await f.request(`${red.url}/location`, { data: fix() })).status, 401);
  assert.equal((await f.request(`${red.url}/location`, { cookie: red.cookie, data: fix(), headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await f.request(`${red.url}/location`, { cookie: red.cookie, data: fix(), headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await f.request(`${red.url}/sharing`, { cookie: red.cookie, data: { enabled: 'yes' } })).status, 400);
  assert.equal((await f.request(`${red.url}/location`, { cookie: red.cookie, data: fix(Date.now(), 0, 0) })).status, 200);
});

test('live stream delivers partner updates and reports disconnections', async t => {
  const f = await fixture(t);
  const red = await f.create();
  const yellow = await f.request(`${red.url}/join`, { data: { invite: red.body.invite } });
  const response = await fetch(`${f.base()}${red.url}/events`, { headers: { Cookie: red.cookie } });
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function next() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      buffer += decoder.decode(value, { stream: true });
    }
    const end = buffer.indexOf('\n\n');
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return JSON.parse(line.slice(6));
  }
  t.after(() => reader.cancel());
  assert.equal((await next()).members[0].connected, true);
  await f.request(`${red.url}/location`, { cookie: yellow.cookie, data: fix() });
  const update = await next();
  assert.equal(update.members[1].location.latitude, 12.9716);
  assert.equal(update.you, 'red');
  assert.equal(update.members[1].connected, false);
});
