// ESLint flat config.
//
// The legacy src/ tree is dense and predates the refactor, so the ruleset starts strict only
// where it catches real errors (no-undef, syntax, unreachable code). Unused variables are a
// warning while the code is migrated. New tooling and tests are held to the recommended set.
import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'public/**', 'docs/**', 'test/artifacts/**', 'tools/shots/**'],
  },
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-empty': 'off',
      'no-constant-condition': 'off',
      'no-useless-escape': 'off',
      'no-prototype-builtins': 'off',
      'no-fallthrough': 'off',
      'no-unreachable': 'warn',
    },
  },
  {
    files: ['tools/**/*.mjs', 'test/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      // Smoke tests evaluate callbacks in the page, where `window` exists.
      globals: { ...globals.node, window: 'readonly', document: 'readonly' },
    },
    rules: {
      ...js.configs.recommended.rules,
    },
  },
];
