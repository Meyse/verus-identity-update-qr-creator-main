module.exports = {
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  testRegex: '(/__tests__/.*|(\\.|/)(test|spec))\\.(t|j)s$',
  moduleFileExtensions: ['ts', 'js', 'json', 'node'],
  testPathIgnorePatterns: [
    'fixtures.js',
    '/credential-lab/',
  ],
  testEnvironment: 'node',
  collectCoverage: false,
  verbose: true,
};
