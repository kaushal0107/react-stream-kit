import { defineConfig, type Options } from 'tsup';

const shared: Options = {
  format: 'esm',
  target: 'es2022',
  dts: true,
  sourcemap: true,
  minify: false,
  tsconfig: 'tsconfig.build.json',
};

export default defineConfig([
  {
    ...shared,
    entry: { index: 'src/index.ts' },
  },
  {
    ...shared,
    entry: { react: 'src/react.ts' },
    // The React entry imports the core through the package's own name so both
    // entries share a single StreamManager implementation at runtime.
    external: ['react', 'react-stream-kit'],
    banner: { js: "'use client';" },
  },
]);
