import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { get, put, BlobPreconditionFailedError } from '@vercel/blob';

const conflict = () => Object.assign(new Error('Your map changed while saving. Please try again.'), { status: 503 });

export async function createFileStore(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(dataDir, 'rooms.json');
  let state;
  try {
    state = JSON.parse(await readFile(dbPath, 'utf8'));
    if (!state.rooms || typeof state.rooms !== 'object') throw new Error('Invalid room database.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { rooms: {} };
  }
  let queue = Promise.resolve();
  async function commit(room) {
    const next = { rooms: { ...state.rooms, [room.id]: room } };
    await writeFile(`${dbPath}.tmp`, JSON.stringify(next), { mode: 0o600 });
    await rename(`${dbPath}.tmp`, dbPath);
    state = next;
    return structuredClone(room);
  }
  function serialize(operation) {
    const result = queue.then(operation);
    // The operation still rejects to its caller; a failed write must not block later writes.
    queue = result.catch(() => {});
    return result;
  }
  return {
    kind: 'file',
    read: async id => structuredClone(state.rooms[id]),
    create: room => serialize(async () => {
      if (state.rooms[room.id]) throw conflict();
      return commit({ ...room, version: 1 });
    }),
    update: (id, change) => serialize(async () => {
      const room = structuredClone(state.rooms[id]);
      const value = change(room);
      if (JSON.stringify(room) === JSON.stringify(state.rooms[id])) return { room, value };
      room.version = (room.version || 0) + 1;
      return { room: await commit(room), value };
    }),
  };
}

export function createBlobStore({ getBlob = get, putBlob = put } = {}) {
  const pathname = id => `rooms/${id}.json`;
  async function read(id) {
    const result = await getBlob(pathname(id), { access: 'private', useCache: false });
    if (!result) return null;
    if (result.statusCode !== 200 || !result.stream || !result.blob.etag) throw new Error('Could not read the latest private map.');
    const room = await new Response(result.stream).json();
    if (room.id !== id || !Array.isArray(room.members)) throw new Error('Invalid saved map.');
    return { room, etag: result.blob.etag };
  }
  const options = { access: 'private', addRandomSuffix: false, contentType: 'application/json', cacheControlMaxAge: 60 };
  return {
    kind: 'blob',
    read: async id => (await read(id))?.room,
    async create(room) {
      const next = { ...room, version: 1 };
      await putBlob(pathname(room.id), JSON.stringify(next), { ...options, allowOverwrite: false });
      return next;
    },
    async update(id, change) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const saved = await read(id);
        const room = saved && structuredClone(saved.room);
        const value = change(room);
        if (!saved) throw new Error('Cannot update a map that does not exist.');
        if (JSON.stringify(room) === JSON.stringify(saved.room)) return { room, value };
        room.version = (room.version || 0) + 1;
        try {
          await putBlob(pathname(id), JSON.stringify(room), { ...options, allowOverwrite: true, ifMatch: saved.etag });
          return { room, value };
        } catch (error) {
          if (!(error instanceof BlobPreconditionFailedError)) throw error;
        }
      }
      throw conflict();
    },
  };
}
