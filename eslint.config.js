import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

/**
 * Lint for bugs, not style: formatting is left to the editor, and `any` is
 * allowed at IPC and JSON boundaries (the typecheck is strict elsewhere).
 */
export default tseslint.config(
  {
    // .claude/worktrees holds agent checkouts with their own copies of the code.
    ignores: ['dist/**', 'dist-cli/**', 'dist-electron/**', 'release/**', 'node_modules/**', 'coverage/**', '.claude/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Input guards match control characters on purpose.
      'no-control-regex': 'off',
    },
  },
  {
    // Scripts that run in a page (the theme bootstrap, Playwright evaluate callbacks).
    files: ['public/**/*.js', 'e2e/**/*.mjs'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-hooks/exhaustive-deps': 'error',
      // These three check what the React Compiler needs to memoize a
      // component. Orion does not use the compiler, and the patterns they flag
      // (syncing state from props in an effect, reading a ref while rendering)
      // are correct without it.
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
    },
  },
  {
    // Test doubles of Monaco and other components mimic a mount-once lifecycle.
    files: ['src/**/*.test.{ts,tsx}'],
    rules: { 'react-hooks/exhaustive-deps': 'off' },
  },
)
