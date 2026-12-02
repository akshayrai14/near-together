import { BlobPreconditionFailedError } from '@vercel/blob';

export function fakeBlob() {
  const files = new Map();
  let version = 0;
  let writes = 0;
  return {
    files,
    get writes() { return writes; },
    async getBlob(pathname, { access, useCache }) {
      if (access !== 'private' || useCache !== false) throw new Error('Tests require consistent private reads.');
      const saved = files.get(pathname);
      return saved ? { statusCode: 200, stream: new Response(saved.body).body, blob: { etag: saved.etag } } : null;
    },
    async putBlob(pathname, body, options) {
      if (options.access !== 'private') throw new Error('Room data must stay private.');
      const saved = files.get(pathname);
      if (saved && !options.allowOverwrite) throw new Error('Blob already exists.');
      if (options.allowOverwrite && (!saved || options.ifMatch !== saved.etag)) throw new BlobPreconditionFailedError();
      const etag = `"${++version}"`;
      files.set(pathname, { body, etag });
      writes++;
      return { etag };
    },
  };
}
