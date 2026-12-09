// 先在暫存資料夾執行 `npm i motion@14.14.0 three@0.187.0 esbuild@0.28.2`，
// 再執行 `node build.mjs <該暫存資料夾>`。勿在 web/ 內安裝 node_modules。
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const deps = resolve(process.argv[2] ?? '.');
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'vendor');
mkdirSync(out, { recursive: true });
const { build } = createRequire(join(deps, 'package.json'))('esbuild');
const version = (name) => JSON.parse(readFileSync(join(deps, 'node_modules', name, 'package.json'))).version;

for (const [entry, file, pkg] of [['entry-motion.js', 'motion-mini.js', 'motion'], ['entry-motion-fx.js', 'motion-fx.js', 'motion'], ['entry-three.js', 'three.js', 'three']]) {
  await build({
    entryPoints: [join(here, entry)], outfile: join(out, file), bundle: true, format: 'esm', minify: true,
    target: 'es2022', nodePaths: [join(deps, 'node_modules')], legalComments: 'inline',
    banner: { js: `/*! ${pkg} ${version(pkg)} | MIT | see ./${pkg}.LICENSE.txt */` },
  });
}
copyFileSync(join(deps, 'node_modules/motion/LICENSE.md'), join(out, 'motion.LICENSE.txt'));
copyFileSync(join(deps, 'node_modules/three/LICENSE'), join(out, 'three.LICENSE.txt'));
copyFileSync(join(deps, 'node_modules/tslib/LICENSE.txt'), join(out, 'tslib.LICENSE.txt'));
const names = ['motion', 'framer-motion', 'motion-dom', 'motion-utils', 'tslib', 'three', 'esbuild'];
writeFileSync(join(out, 'versions.json'), JSON.stringify(Object.fromEntries(names.map((n) => [n, version(n)])), null, 2) + '\n');
