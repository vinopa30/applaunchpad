// Expo config plugin, for Android only: a release build refuses plain http, and the kit talks to the toolkit
// over http://localhost. Only a build made for shooting is changed.
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = (config) => {
  if (process.env.EXPO_PUBLIC_STORESHOOT !== '1') return config;
  return withAndroidManifest(config, (found) => {
    found.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true';
    return found;
  });
};
