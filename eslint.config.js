import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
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
      '**/storybook-static/**',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    // one set of form controls (components/ui/field.tsx, select.tsx, button.tsx): no raw input,
    // select, textarea or button in the web app outside components/ui; a raw one that is really needed (a hidden
    // file input) takes an eslint-disable comment with the reason
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['apps/web/src/components/ui/**', 'apps/web/src/**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXOpeningElement[name.name=/^(input|select|textarea)$/]',
          message:
            'Use the shared controls in components/ui (TextInput, TextArea, Select, DateInput, TimeInput, DateTimeInput, SearchInput, Checkbox, Radio).',
        },
        {
          selector: 'JSXOpeningElement[name.name="button"]',
          message:
            'Use Button (components/ui/button.tsx) or FieldButton; a whole-row click target that cannot be a Button takes an eslint-disable comment "raw button: row target".',
        },
      ],
    },
  },
);
