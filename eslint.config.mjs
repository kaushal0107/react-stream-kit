import js from '@eslint/js';
import nextVitals from 'eslint-config-next/core-web-vitals';
import prettier from 'eslint-config-prettier/flat';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const demoFiles = ['apps/demo/**/*.{ts,tsx,js,mjs}'];

/**
 * eslint-config-next ships its own typescript-eslint plugin and parser. Use the
 * workspace's instead (configured above) to avoid "Cannot redefine plugin".
 */
const nextForDemo = nextVitals.map(({ plugins = {}, languageOptions = {}, ...config }) => {
  const otherPlugins = { ...plugins };
  delete otherPlugins['@typescript-eslint'];
  const otherLanguageOptions = { ...languageOptions };
  delete otherLanguageOptions.parser;
  return {
    ...config,
    files: demoFiles,
    plugins: otherPlugins,
    languageOptions: otherLanguageOptions,
  };
});

export default defineConfig(
  globalIgnores([
    '**/node_modules/**',
    '**/dist/**',
    '**/coverage/**',
    '**/.next/**',
    '**/next-env.d.ts',
    '**/playwright-report/**',
    '**/test-results/**',
  ]),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.mjs', 'apps/demo/*.mjs', 'apps/demo/scripts/*.mjs'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: false }],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // The library: React hooks rules only (no Next.js).
  {
    files: ['packages/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat['recommended-latest']],
  },
  {
    files: ['packages/**/test/**/*.{ts,tsx}'],
    rules: {
      // Tests reach into internals and build deliberately loose fixtures.
      '@typescript-eslint/dot-notation': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },

  // The demo app: Next.js + Core Web Vitals rules (includes react-hooks).
  ...nextForDemo,
  {
    files: demoFiles,
    settings: { next: { rootDir: 'apps/demo/' } },
  },

  prettier,
);
