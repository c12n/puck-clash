#!/bin/sh
# Copy the shared web game into the iOS and Android app bundles.
set -e
cd "$(dirname "$0")/.."
for f in index.html styles.css game.js app.js cards-snapshot.json icon.svg icon-1024.png manifest.webmanifest; do
  cp "web/$f" "ios/PuckClash/Web/$f"
  cp "web/$f" "android/app/src/main/assets/web/$f"
done
echo "web assets synced"
