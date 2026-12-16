import * as esbuild from 'esbuild';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const dev = process.argv.includes('--dev');
const options = {
  entryPoints: ['widget.jsx'],
  bundle: true,
  minify: !dev,
  sourcemap: dev,
  define: dev ? {} : { 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.svg': 'file' },
  outdir: dev ? 'preview/__assistant/assets' : 'assets',
  plugins: [{
    name: 'patternfly-shadow-tokens',
    setup(build) {
      build.onLoad({ filter: /[\\/]@patternfly[\\/]react-core[\\/]dist[\\/]styles[\\/]base\.css$/ }, async ({ path }) => ({
        contents: (await readFile(path, 'utf8')).replace(/:root\b/g, ':host'),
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
  await context.serve({ servedir: 'preview', host: '127.0.0.1', port: 8080 });
  console.log('Preview available at http://127.0.0.1:8080');
} else {
  await esbuild.build(options);
}
