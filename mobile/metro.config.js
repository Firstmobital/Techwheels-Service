/**
 * Metro Configuration for Techwheels Mobile App
 * Handles path aliases and optimizations
 */

const { getDefaultConfig } = require('expo/metro-config')
const { withNativeWind } = require('nativewind/metro')
const path = require('path')

const config = getDefaultConfig(__dirname)

// Configure path aliases for Metro
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
}

// Add alias resolution for @ imports

// Map @ to ./src
config.projectRoot = __dirname
config.watchFolders = [
  __dirname,
  path.resolve(__dirname, '..'),
]

// Shared web files (../src) are bundled too. Their `react`, `react-native` and Supabase imports must use
// the app's own copies in mobile/node_modules: a second React from the repo root breaks hooks.
// (tsconfig "paths" maps react to @types/react for the type check only, so app.json turns off
// experiments.tsconfigPaths and the bundler never reads those paths.)
const PINNED_TO_APP = /^(react|react\/.+|react-native|react-native\/.+|@supabase\/supabase-js)$/
const appRoot = __dirname + path.sep
const upstreamResolve = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstreamResolve ?? context.resolveRequest
  if (PINNED_TO_APP.test(moduleName) && !context.originModulePath.startsWith(appRoot)) {
    return resolve({ ...context, originModulePath: path.join(__dirname, 'package.json') }, moduleName, platform)
  }
  return resolve(context, moduleName, platform)
}

module.exports = withNativeWind(config, {
  input: path.resolve(__dirname, 'src/global.css'),
  configPath: path.resolve(__dirname, 'tailwind.config.js'),
})
