// TypeScript leaves relative imports without extensions. Node needs them, bundlers do not mind.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'dist');
const relativeImport = /((?:from|import)\s*\(?\s*['"])(\.{1,2}\/[^'"]*|\.{1,2})(['"])/g;

for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|d\.ts)$/.test(entry.name)) continue;
  const file = join(entry.parentPath, entry.name);
  const source = readFileSync(file, 'utf8');
  const fixed = source.replace(relativeImport, (match, before, path, after) => {
    if (/\.(js|json)$/.test(path)) return match;
    const target = resolve(dirname(file), path);
    if (existsSync(`${target}.js`)) return `${before}${path}.js${after}`;
    if (existsSync(join(target, 'index.js'))) return `${before}${path}/index.js${after}`;
    throw new Error(`Cannot resolve ${path} in ${file}`);
  });
  if (fixed !== source) writeFileSync(file, fixed);
}
