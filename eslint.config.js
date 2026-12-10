import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      'prototypes/**',
      'docs/database/editor-prototype/**',
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '.github/modernize/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
);
