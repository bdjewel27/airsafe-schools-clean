import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/cdk.out/**',
      '**/.gradle/**',
      '**/.idea/**',
      '**/android/**',
      '**/.git/**',
      'infra/**/*.js',
      'infra/**/*.d.ts',
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-debugger': 'error',
      'no-duplicate-case': 'error',
    },
  },
  {
    files: [
      'shared/policy/src/**/*.ts',
      'mcp/src/**/*.ts',
      'services/api/src/bedrock.ts',
      'services/api/src/controllers/**/*.ts',
      'services/api/src/routes/**/*.ts',
      'services/api/src/repositories/**/*.ts',
      'services/api/src/services/**/*.ts',
      'services/api/src/shared/**/*.ts',
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  }
);
