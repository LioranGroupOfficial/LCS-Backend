module.exports = {
  rootDir: '..',
  moduleFileExtensions: ['js', 'json', 'ts'],
  testEnvironment: 'node',
  testRegex: '(/test/.*|/src/).*\\.spec\\.ts$',
  transform: { '^.+\\.(t|j)s$': 'ts-jest' },
  setupFiles: ['<rootDir>/test/setup/test-env.ts'],
  moduleNameMapper: {
    '^@liorandb/driver$': '<rootDir>/test/setup/liorandb-driver.mock.ts',
    '^jose$': '<rootDir>/test/setup/jose.mock.ts',
  },
  collectCoverageFrom: ['src/**/*.(t|j)s'],
  coverageDirectory: '<rootDir>/test/reports/coverage',
  coverageReporters: ['text', 'json-summary', 'lcov'],
  maxWorkers: 1,
  detectOpenHandles: true,
  forceExit: false,
};
