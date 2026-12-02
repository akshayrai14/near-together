import { createHandler } from '../server.js';
import { createBlobStore } from '../storage.js';

const handler = await createHandler({ store: createBlobStore(), secureCookies: true });
export default handler;
