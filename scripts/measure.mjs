import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

for (const asset of ['widget.js', 'panel.js', 'panel.css']) {
  const bytes = await readFile(new URL('../assets/' + asset, import.meta.url));
  const compressed = gzipSync(bytes, { level: 9 });
  console.log(`${asset}: ${bytes.length} bytes, ${compressed.length} bytes gzip`);
}
