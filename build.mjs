// Builds Workingtitle3D.html: one self-contained file, double-click to run, offline.
// The worker is bundled first and handed to the main bundle as a string. The STEP worker (its
// reader is most of the file) sits in a text element the page reads only when a STEP file opens,
// so the page's own script never carries it. Every engine (.wasm) goes in deflated; the workers
// unpack it with the browser's own DecompressionStream (no fetch: it opens from file:// too).
// Every folder in src/tools/ is a plugin: index.js (panel, main thread) and
// compute.js (worker). Both lists are generated, so a new tool is a new folder.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = path.join(root, 'src');
// --out <file> writes the build elsewhere (a check build that leaves the test build alone)
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(root, 'Workingtitle3D.html');
const watch = process.argv.includes('--watch');

function toolIds() {
  const dir = path.join(src, 'tools');
  return fs.readdirSync(dir).filter(d => fs.existsSync(path.join(dir, d, 'index.js'))).sort();
}

function virtuals(workerSource) {
  return {
    name: 'virtuals',
    setup(b) {
      b.onResolve({ filter: /^virtual:/ }, a => ({ path: a.path, namespace: 'virtual' }));
      b.onLoad({ filter: /.*/, namespace: 'virtual' }, a => {
        const ids = toolIds();
        const rel = f => JSON.stringify(path.join(src, 'tools', f).replace(/\\/g, '/'));
        if (a.path === 'virtual:tools-ui') {
          return { contents: ids.map((id, i) => `import t${i} from ${rel(id + '/index.js')};`).join('\n')
            + `\nexport default [${ids.map((_, i) => 't' + i).join(',')}];`, resolveDir: src };
        }
        if (a.path === 'virtual:tools-compute') {
          return { contents: ids.map((id, i) => `import * as t${i} from ${rel(id + '/compute.js')};`).join('\n')
            + `\nexport default {${ids.map((id, i) => JSON.stringify(id) + ':t' + i).join(',')}};`, resolveDir: src };
        }
        if (a.path === 'virtual:worker-src') {
          return { contents: `export default ${JSON.stringify(workerSource)};`, resolveDir: src };
        }
      });
    },
  };
}

// engines are embedded as bytes, deflated (unpackWasm in meshio.js reads them back); a file
// deflated once is kept while watching
const packed = new Map();
const packWasm = {
  name: 'pack-wasm',
  setup(b) {
    b.onLoad({ filter: /\.wasm$/ }, a => {
      const st = fs.statSync(a.path), k = `${a.path}:${st.size}:${st.mtimeMs}`;
      if (!packed.has(k)) packed.set(k, zlib.deflateRawSync(fs.readFileSync(a.path), { level: 9 }));
      return { contents: packed.get(k), loader: 'binary' };
    });
  },
};

// the boolean library's engine is embedded as bytes; its Node-only branches are never taken here
const common = { bundle: true, format: 'iife', target: 'es2022', minify: !watch, legalComments: 'none', write: false, logLevel: 'silent',
  loader: { '.wasm': 'binary' }, external: ['node:*', 'module'], define: { 'import.meta.url': '"file:///app/"' } };

async function build() {
  const t0 = Date.now();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const w = await esbuild.build({ ...common, entryPoints: [path.join(src, 'core', 'worker.js')], plugins: [virtuals(''), packWasm] });
  const workerSource = w.outputFiles[0].text;
  // the STEP worker: the CAD reader's Node-only branches (fs, path) are never taken in a page.
  // It goes in as raw text, so a closing script tag in it is written so the page does not end
  // there; "<!--" in raw script text changes how the page reads what follows, so it stops the build.
  const c = await esbuild.build({ ...common, entryPoints: [path.join(src, 'core', 'cadworker.js')], plugins: [virtuals(''), packWasm],
    external: [...common.external, 'fs', 'path', 'crypto', 'url', 'worker_threads', 'child_process'] });
  const cadSource = c.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  if (cadSource.includes('<!--')) throw new Error('the STEP worker holds "<!--", which its text element cannot carry as it is');
  const m = await esbuild.build({ ...common, entryPoints: [path.join(src, 'core', 'main.js')], plugins: [virtuals(workerSource)],
    define: { ...common.define, __WT3D_VERSION__: JSON.stringify(pkg.version) } });
  const js = m.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const css = fs.readFileSync(path.join(src, 'core', 'theme.css'), 'utf8');
  // the licences travel inside the one file: our notice and licence (AGPL-3.0-or-later), and every
  // bundled library's (their terms ask for it)
  const legal = ['NOTICE', 'LICENSE', 'THIRD-PARTY-NOTICES.txt'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n\n')
    .replace(/<\/script/gi, '<\\/script');
  const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8')
    .replace('/*CSS*/', () => css)
    .replace('/*JS*/', () => js)
    .replace('</body>', () => `<script type="text/plain" id="licences">\n${legal}</script>\n<script type="text/plain" id="cadworker">${cadSource}</script>\n</body>`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  console.log(`Workingtitle3D.html v${pkg.version}  ${(html.length / 1024).toFixed(0)} KB  ${Date.now() - t0} ms  tools: ${toolIds().join(', ')}`);
}

try {
  await build();
} catch (e) {
  console.error(e.errors ? e.errors.map(x => `${x.location?.file}:${x.location?.line} ${x.text}`).join('\n') : e);
  if (!watch) process.exit(1);
}
if (watch) {
  let timer = null;
  fs.watch(src, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => build().catch(e => console.error(e.message)), 100);
  });
  console.log('watching src/');
}
