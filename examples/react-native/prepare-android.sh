#!/usr/bin/env bash
# Generates this example's Android project from the official React Native 0.77.3 template
# (@react-native-community/template@0.77.3 from npm, as `react-native init` copies it), then
# applies the example's changes. Safe to run again: android/ is replaced.
#
# The native project is not committed: the template is the source of truth for its Gradle,
# Kotlin and React Native plugin setup. This is the same path the @mozia/react-native SDK's
# own Android CI uses (scripts/android-app-e2e.sh there).
#
# Changes to the template:
#   - app id io.mozia.examples.rntasks, project and component name MoziaTasks, label;
#   - the JS bundle is embedded in debug builds too (debuggableVariants = []), so a debug APK
#     runs on a phone without a Metro server. Cleartext HTTP stays debug-only (template).
set -euo pipefail
cd "$(dirname "$0")"
TEMPLATE=@react-native-community/template@0.77.3
APP_ID=io.mozia.examples.rntasks
test -f src/mozia.config.json || { echo "src/mozia.config.json is missing: run 'npm run config' first"; exit 1; }

tpl=$(mktemp -d)
trap 'rm -rf "$tpl"' EXIT
(cd "$tpl" && npm pack "$TEMPLATE" --silent > /dev/null && tar -xzf ./*.tgz)
rm -rf android
cp -R "$tpl/package/template/android" android

cd android
sed -i.bak "s/rootProject.name = 'HelloWorld'/rootProject.name = 'MoziaTasks'/" settings.gradle
sed -i.bak "s/applicationId \"com.helloworld\"/applicationId \"$APP_ID\"/" app/build.gradle
sed -i.bak 's|// debuggableVariants = \["liteDebug", "prodDebug"\]|debuggableVariants = []|' app/build.gradle
sed -i.bak 's/getMainComponentName(): String = "HelloWorld"/getMainComponentName(): String = "MoziaTasks"/' \
  app/src/main/java/com/helloworld/MainActivity.kt
sed -i.bak 's/>HelloWorld</>Mozia Tasks</' app/src/main/res/values/strings.xml
find . -name '*.bak' -delete

grep -q "rootProject.name = 'MoziaTasks'" settings.gradle || { echo "project name not set"; exit 1; }
grep -q "applicationId \"$APP_ID\"" app/build.gradle || { echo "applicationId not set"; exit 1; }
grep -Eq '^[[:space:]]+debuggableVariants = \[\]' app/build.gradle || { echo "debuggableVariants not set"; exit 1; }
grep -q '"MoziaTasks"' app/src/main/java/com/helloworld/MainActivity.kt || { echo "component name not set"; exit 1; }
grep -q 'android:allowBackup="false"' app/src/main/AndroidManifest.xml || { echo "the template no longer disables backups"; exit 1; }
echo "android/ is ready: $TEMPLATE, app id $APP_ID"
