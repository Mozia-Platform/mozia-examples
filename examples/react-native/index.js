import React from 'react';
import { AppRegistry } from 'react-native';
import App from './src/App';
// PUBLIC values only, written by `npm run config` from the backend provisioning (git-ignored).
import values from './src/mozia.config.json';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => () => React.createElement(App, { values }));
