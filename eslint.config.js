import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

/**
 * Rozgar never sends email (SECURITY §4.7, WORKFLOW rule 6): the Gmail code may only create drafts.
 * Any reference to a Gmail send method or endpoint in src/ is an error. `tests/security/gmail/no-send.test.ts`
 * also scans the raw source text (comments included).
 */
const NO_GMAIL_SEND = [
  {
    selector: 'Literal[value=/(messages|drafts)\\s*[.:\\x2f]\\s*send/i]',
    message: 'Rozgar never sends email: only users.drafts.create is allowed (SECURITY §4.7).',
  },
  {
    selector: 'TemplateElement[value.raw=/(messages|drafts)\\s*[.:\\x2f]\\s*send/i]',
    message: 'Rozgar never sends email: only users.drafts.create is allowed (SECURITY §4.7).',
  },
  {
    selector: "MemberExpression[property.name='send'][object.property.name=/^(messages|drafts)$/]",
    message: 'Rozgar never sends email: only users.drafts.create is allowed (SECURITY §4.7).',
  },
  {
    selector: "MemberExpression[property.name='send'][object.name=/^(messages|drafts)$/]",
    message: 'Rozgar never sends email: only users.drafts.create is allowed (SECURITY §4.7).',
  },
];

export default defineConfig(
  {
    ignores: [
      'node_modules/',
      'out/',
      'dist/',
      'release/',
      'drizzle/',
      'test-results/',
      'playwright-report/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.web.json', './tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-eval': 'error',
      'no-implied-eval': 'off',
      '@typescript-eslint/no-implied-eval': 'error',
      'no-new-func': 'error',
    },
  },
  {
    // electron-builder hooks are CommonJS.
    files: ['build/**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['**/*.{js,cjs,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/main/**/*.ts', 'src/preload/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...NO_GMAIL_SEND] },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat['recommended-latest'],
    languageOptions: { globals: globals.browser },
    rules: {
      ...reactHooks.configs.flat['recommended-latest'].rules,
      // The renderer is sandboxed: it must not reach for Node or Electron APIs.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['electron', 'electron/*'], message: 'Use window.rozgar (typed IPC) instead.' },
            { group: ['node:*'], message: 'Node APIs are unavailable in the sandboxed renderer.' },
            { group: ['**/main/**', '**/preload/**'], message: 'Renderer may only import shared code.' },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...NO_GMAIL_SEND,
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'Render untrusted HTML only through the sanitizer (SECURITY §4.4).',
        },
      ],
    },
  },
  {
    // Preload: only the dependency-free contract files may be imported as values.
    files: ['src/preload/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['zod', 'drizzle-orm', 'drizzle-orm/*'],
              message: 'The sandboxed preload must stay dependency-free.',
            },
          ],
        },
      ],
    },
  },
);
