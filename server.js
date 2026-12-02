import http from 'node:http';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFileStore, createBlobStore } from './storage.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const secret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const matches = (value, hash) => typeof value === 'string' && timingSafeEqual(Buffer.from(digest(value)), Buffer.from(hash));
const fail = (status, message) => Object.assign(new Error(message), { status });
const staticFiles = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/landmarks.js', ['public/landmarks.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['public/styles.css', 'text/css; charset=utf-8']],
  ['/hearts.css', ['public/hearts.css', 'text/css; charset=utf-8']],
  ['/leaflet/leaflet.js', ['node_modules/leaflet/dist/leaflet.js', 'text/javascript; charset=utf-8']],
  ['/leaflet/leaflet.css', ['node_modules/leaflet/dist/leaflet.css', 'text/css; charset=utf-8']],
]);

export async function createHandler({ dataDir = process.env.DATA_DIR || path.join(root, 'data'), secureCookies = process.env.SECURE_COOKIES === '1', store, syncMode, pollInterval = 30_000 } = {}) {
  store ||= process.env.VERCEL || process.env.STORAGE_MODE === 'blob' ? createBlobStore() : await createFileStore(dataDir);
  syncMode ||= store.kind === 'blob' ? 'poll' : 'events';
  const streams = new Map();
  const rateLimits = new Map();

  function member(req, room) {
    const cookie = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`near_${room.id}=`));
    const token = cookie?.slice(cookie.indexOf('=') + 1);
    return room.members.find(person => matches(token, person.tokenHash));
  }

  function authorize(req, room) {
    const person = room && member(req, room);
    if (!person) throw fail(401, 'This browser does not have a seat in this pair. Ask your partner for an unused invite link.');
    return { room, person };
  }

  function setCookie(req, res, id, token) {
    const secure = secureCookies || req.socket.encrypted;
    res.setHeader('Set-Cookie', `near_${id}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000${secure ? '; Secure' : ''}`);
  }

  function snapshot(room, person) {
    return {
      roomId: room.id,
      version: room.version || 0,
      sync: { mode: syncMode, interval: pollInterval },
      you: person.id,
      invite: person.id === 'red' && room.members.length === 1 ? room.invite : null,
      members: room.members.map(({ id, tokenHash, location, permissionConfirmedAt, permissionGrantedAt, sharing }) => ({
        id, location, permissionConfirmedAt, permissionGrantedAt: permissionGrantedAt || null, sharing,
        connected: syncMode === 'poll'
          ? Boolean(sharing && location && Date.now() - Date.parse(location.receivedAt) < 180_000)
          : [...(streams.get(room.id) || [])].some(stream => stream.tokenHash === tokenHash),
      })),
    };
  }

  async function broadcast(id) {
    if (syncMode !== 'events' || !streams.has(id)) return;
    const room = await store.read(id);
    for (const stream of streams.get(id) || []) {
      if (stream.res.writableEnded || stream.res.destroyed) continue;
      const person = room.members.find(item => item.tokenHash === stream.tokenHash);
      if (!person) {
        streams.get(id)?.delete(stream);
        stream.res.write('event: seat-revoked\ndata: {}\n\n');
        stream.res.end();
        continue;
      }
      stream.res.write(`data: ${JSON.stringify(snapshot(room, person))}\n\n`);
    }
    if (!streams.get(id)?.size) streams.delete(id);
  }

  async function body(req) {
    let text = req.body === undefined ? '' : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (req.body === undefined) {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        text += chunk;
        if (Buffer.byteLength(text) > 8192) {
          req.resume();
          throw fail(413, 'Request is too large.');
        }
      }
    }
    if (Buffer.byteLength(text) > 8192) throw fail(413, 'Request is too large.');
    let input;
    try { input = JSON.parse(text || '{}'); }
    catch { throw fail(400, 'Request must contain valid JSON.'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'Request must contain a JSON object.');
    return input;
  }

  function limit(req) {
    const key = req.socket.remoteAddress;
    const now = Date.now();
    for (const [ip, value] of rateLimits) if (now > value.until) rateLimits.delete(ip);
    const entry = rateLimits.get(key) || { count: 0, until: now + 60_000 };
    if (++entry.count > 30) throw fail(429, 'Too many pairing attempts. Please wait a minute.');
    rateLimits.set(key, entry);
  }

  const handler = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self)');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && ['/health', '/api/health'].includes(url.pathname)) return json(200, { ok: true, storage: store.kind, sync: syncMode });
      if (!url.pathname.startsWith('/api/')) {
        const file = staticFiles.get(url.pathname);
        if (req.method !== 'GET' || !file) throw fail(404, 'Page not found.');
        const content = await readFile(path.join(root, file[0]));
        res.writeHead(200, { 'Content-Type': file[1] });
        return res.end(content);
      }
      if (req.method !== 'GET') {
        if (req.headers['sec-fetch-site'] === 'cross-site') throw fail(403, 'Cross-site requests are not allowed.');
        if (req.headers.origin && (!URL.canParse(req.headers.origin) || new URL(req.headers.origin).host !== req.headers.host)) throw fail(403, 'Request origin does not match this app.');
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, 'Use application/json.');
      }
      if (req.method === 'POST' && url.pathname === '/api/rooms') {
        limit(req);
        await body(req);
        const id = randomBytes(12).toString('hex');
        const token = secret();
        const room = await store.create({ id, invite: secret(), members: [{ id: 'red', tokenHash: digest(token), location: null, permissionConfirmedAt: null, sharing: false }] });
        setCookie(req, res, id, token);
        return json(201, snapshot(room, room.members[0]));
      }
      const route = /^\/api\/rooms\/([a-f0-9]{24})(?:\/(join|location|permission|sharing|events|reset))?$/.exec(url.pathname);
      if (!route) throw fail(404, 'Endpoint not found.');
      const [, id, action] = route;
      if (req.method === 'POST' && action === 'join') {
        limit(req);
        const input = await body(req);
        const token = secret();
        const { room, value: personId } = await store.update(id, room => {
          if (!room) throw fail(403, 'This invite link is invalid.');
          const existing = member(req, room);
          if (existing) return existing.id;
          if (!matches(input.invite, digest(room.invite))) throw fail(403, 'This invite link is invalid.');
          if (room.members.length >= 2) throw fail(409, 'Both seats are taken. This private map only allows two browsers.');
          room.members.push({ id: 'yellow', tokenHash: digest(token), location: null, permissionConfirmedAt: null, sharing: false });
          return 'yellow';
        });
        if (!member(req, room)) setCookie(req, res, id, token);
        await broadcast(id);
        return json(200, snapshot(room, room.members.find(person => person.id === personId)));
      }
      const { room, person } = authorize(req, await store.read(id));
      if (req.method === 'GET' && !action) return json(200, snapshot(room, person));
      if (req.method === 'GET' && action === 'events') {
        if (syncMode !== 'events') throw fail(404, 'This deployment uses foreground polling, not live streams.');
        if ([...(streams.get(id) || [])].filter(stream => stream.personId === person.id).length >= 5) throw fail(429, 'Too many open tabs. Close another tab and reconnect.');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        const stream = { res, personId: person.id, tokenHash: person.tokenHash };
        if (!streams.has(id)) streams.set(id, new Set());
        streams.get(id).add(stream);
        const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 20_000);
        res.on('close', () => {
          clearInterval(heartbeat);
          streams.get(id)?.delete(stream);
          if (!streams.get(id)?.size) streams.delete(id);
          broadcast(id).catch(error => console.error('Could not update connection status:', error));
        });
        await broadcast(id);
        return;
      }
      if (req.method !== 'POST') throw fail(405, 'Method not allowed.');
      const input = await body(req);
      let updated;
      if (action === 'location') {
        const { latitude, longitude, accuracy, timestamp } = input;
        if (![latitude, longitude, accuracy, timestamp].every(Number.isFinite) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0 || timestamp < 0 || timestamp > Date.now() + 60_000) throw fail(400, 'Invalid location coordinates or timestamp.');
        updated = await store.update(id, latest => {
          const { person: current } = authorize(req, latest);
          if (!current.location || timestamp > current.location.timestamp) {
            current.location = { latitude, longitude, accuracy, timestamp, receivedAt: new Date().toISOString() };
          }
          current.sharing = true;
        });
      } else if (action === 'permission') {
        if (input.newGrant !== undefined && typeof input.newGrant !== 'boolean') throw fail(400, 'Permission grant flag must be true or false.');
        updated = await store.update(id, latest => {
          const { person: current } = authorize(req, latest);
          current.permissionConfirmedAt = new Date().toISOString();
          if (input.newGrant) current.permissionGrantedAt = current.permissionConfirmedAt;
        });
      } else if (action === 'reset') {
        if (person.id !== 'red') throw fail(403, 'Only person one can replace the yellow seat.');
        const invite = secret();
        updated = await store.update(id, latest => {
          if (authorize(req, latest).person.id !== 'red') throw fail(403, 'Only person one can replace the yellow seat.');
          latest.members = latest.members.filter(item => item.id === 'red');
          latest.invite = invite;
        });
      } else if (action === 'sharing') {
        if (typeof input.enabled !== 'boolean') throw fail(400, 'Sharing must be true or false.');
        updated = await store.update(id, latest => { authorize(req, latest).person.sharing = input.enabled; });
      } else throw fail(404, 'Endpoint not found.');
      await broadcast(id);
      return json(200, snapshot(updated.room, updated.room.members.find(item => item.id === person.id)));
    } catch (error) {
      if (!error.status) console.error('Request failed:', error);
      if (error.status === 413) res.setHeader('Connection', 'close');
      if (!res.headersSent) json(error.status || 500, { error: error.status ? error.message : 'The server could not save your update. Please try again.' });
      else res.end();
    }
  };
  handler.closeConnections = () => {
    for (const entries of streams.values()) for (const stream of entries) stream.res.end();
  };
  return handler;
}

export async function createApp(options) {
  const handler = await createHandler(options);
  const server = http.createServer(handler);
  server.requestTimeout = 30_000;
  server.closeConnections = handler.closeConnections;
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const server = await createApp();
  server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Near Together is running at http://localhost:${port}`));
}
