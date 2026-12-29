import * as esbuild from 'esbuild';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const dev = process.argv.includes('--dev');
const preview = dev ? await import('./dev-server.mjs') : null;
const options = {
  entryPoints: { widget: 'widget/launcher.js', panel: 'widget/index.jsx' },
  format: 'esm',
  bundle: true,
  minify: !dev,
  sourcemap: dev,
  define: {
    ...(dev ? {} : { 'process.env.NODE_ENV': '"production"' }),
    __RESPONSES_URL__: JSON.stringify(dev ? '/__assistant/responses' :
      process.env.WFNAV_RESPONSES_URL || '/__assistant/responses'),
    __PREVIEW_MODEL__: JSON.stringify(preview?.model || ''),
    __RESPONSES_MODEL__: JSON.stringify(dev ? '' : process.env.WFNAV_RESPONSES_MODEL || ''),
  },
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.svg': 'file' },
  outdir: dev ? 'preview/__assistant/assets' : 'assets',
  plugins: [{
    name: 'patternfly-shadow-tokens',
    setup(build) {
      build.onLoad({ filter: /[\\/]@patternfly[\\/]react-core[\\/]dist[\\/]styles[\\/]base\.css$/ }, async ({ path }) => ({
        contents: (await readFile(path, 'utf8')).replace(
          /:root:where\(([^)]+)\)/g, ':host($1)',
        ).replace(/:root\b/g, ':host'),
        loader: 'css',
        resolveDir: dirname(path),
      }));
    },
  }],
  logLevel: 'info',
};

if (dev) {
  const context = await esbuild.context(options);
  await context.watch();
  const { port } = await context.serve({ servedir: 'preview', host: '127.0.0.1' });
  const server = preview.servePreview(port);
  server.on('listening', () => console.log('Preview available at http://127.0.0.1:3000'));
} else {
  await esbuild.build(options);
}
