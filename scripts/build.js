import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(new URL('public/', root), output, { recursive: true });
await mkdir(new URL('leaflet/', output), { recursive: true });
for (const name of ['leaflet.css', 'leaflet.js', 'images']) {
  await cp(new URL(`node_modules/leaflet/dist/${name}`, root), new URL(`leaflet/${name}`, output), { recursive: true });
}
await cp(new URL('node_modules/leaflet/LICENSE', root), new URL('leaflet/LICENSE', output));
console.log(`Built static assets in ${fileURLToPath(output)}`);
