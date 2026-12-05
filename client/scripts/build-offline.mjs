// Builds a single self-contained HTML file where the game server runs inside the page.
// Usage: npm run build:offline -w client  ->  client/dist-offline/wargame.html
import { build } from 'vite';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const outDir = 'dist-offline';
process.env.VITE_OFFLINE = '1';
await build({ base: './', build: { outDir, emptyOutDir: true, modulePreload: false } });

let html = await readFile(join(outDir, 'index.html'), 'utf8');
const assets = join(outDir, 'assets');
for (const f of await readdir(assets)) {
  const body = await readFile(join(assets, f), 'utf8');
  if (f.endsWith('.js')) {
    if (body.includes('</script')) throw new Error('bundle contains </script');
    html = html.replace(new RegExp(`<script type="module" crossorigin src="\\./assets/${f}"></script>`), () => '');
    html = html.replace('</body>', () => `<script type="module">${body}</script>\n</body>`);
  } else if (f.endsWith('.css')) {
    html = html.replace(new RegExp(`<link rel="stylesheet" crossorigin href="\\./assets/${f}">`), () => `<style>${body}</style>`);
  }
}
if (/\.\/assets\//.test(html)) throw new Error('some assets were not inlined');
await writeFile(join(outDir, 'wargame.html'), html);
console.log(`Wrote ${outDir}/wargame.html (${(html.length / 1024).toFixed(0)} KB)`);
