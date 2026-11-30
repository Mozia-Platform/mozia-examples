module.exports = {
  preset: 'react-native',
  // @mozia/react-native ships TypeScript source, so Babel compiles it like the app's own code.
  transformIgnorePatterns: ['node_modules/(?!((jest-)?react-native|@react-native(-community)?|@mozia)/)'],
  setupFiles: ['<rootDir>/jest.setup.js'],
};
