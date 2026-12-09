/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/tests', '<rootDir>/evals'],
  testMatch: [
    // Unit tests
    '**/__tests__/**/*.unit.test.ts',
    '**/src/**/*.unit.test.ts',
    '**/tests/unit/**/*.unit.test.ts',
    // Integration tests
    '**/tests/integration/**/*.integration.test.ts',
    // E2E tests
    '**/tests/e2e/**/*.e2e.test.ts',
  ],
  setupFiles: ['<rootDir>/src/app/test/setup-env.ts'],
  setupFilesAfterEnv: ['<rootDir>/src/app/test/setup.ts'],
  maxWorkers: 1,
  moduleNameMapper: {
    '^@app/(.*)$': '<rootDir>/src/app/$1',
    '^@domain/(.*)$': '<rootDir>/src/domain/$1',
    '^@infra/(.*)$': '<rootDir>/src/infra/$1',
    '^@shared/(.*)$': '<rootDir>/src/shared/$1',
    '^@config/(.*)$': '<rootDir>/src/config/$1',
    '^@main/(.*)$': '<rootDir>/src/main/$1',
    '^@evals/(.*)$': '<rootDir>/evals/$1',
    '^@tests/(.*)$': '<rootDir>/tests/$1',
    // The real SDK is ESM-only; see the stub's header.
    '^@anthropic-ai/claude-agent-sdk$': '<rootDir>/tests/helpers/claude-agent-sdk.stub.ts',
  },
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
  },

  // Coverage configuration
  // Collect coverage only in explicit coverage runs
  collectCoverage: false,
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/**/index.ts',
    '!src/**/*.test.ts',
    '!src/**/*.spec.ts',
    '!src/**/__tests__/**',
    '!src/**/test/**',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html', 'json'],
  coverageThreshold: {
    global: {
      branches: 70,
      functions: 80,
      lines: 80,
      statements: 80,
    },
    './src/domain/': {
      branches: 75,
      functions: 85,
      lines: 85,
      statements: 85,
    },
    './src/infra/': {
      branches: 65,
      functions: 75,
      lines: 75,
      statements: 75,
    },
  },

  // Test timeouts
  testTimeout: 30000, // 30 seconds for all tests

  // Do NOT force-exit: the embedding service's native ONNX session needs its background thread
  // pool to unwind on its own after EmbeddingService.dispose() releases it (see
  // src/app/test/setup.ts's afterAll) — forceExit kills the process before that finishes and
  // aborts with `libc++abi: mutex lock failed` (exit 134) instead of exiting 0/1.
  forceExit: false,
  detectOpenHandles: true,

  // Error handling
  bail: false, // Don't stop on first failure
  verbose: true,

  // Ignore patterns
  testPathIgnorePatterns: [
    '/node_modules/',
    '/dist/',
    '/coverage/',
  ],

  // Module directories
  moduleDirectories: ['node_modules', 'src'],
};
