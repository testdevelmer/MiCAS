import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

// Run against the actual production output, including files copied from public/.
const assets = join(import.meta.dirname, '..', 'dist', 'assets');
const unexpected = readdirSync(assets, { recursive: true }).filter((file) =>
  file.split(sep)[0] === 'aistudio' || /\.(?:md|mp4|html?|mjs|pdf)$/i.test(file)
);
if (unexpected.length) {
  throw new Error(`Unexpected public build assets: ${unexpected.join(', ')}`);
}
