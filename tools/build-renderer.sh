#!/bin/sh
# Regenerate the two browser modules from the pinned upstream Three.js release.
set -eu
project=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
npm install --no-save --no-audit --no-fund three@0.170.0 esbuild@0.25.12
cat > entry.mjs <<'JS'
export { RoomEnvironment } from './node_modules/three/examples/jsm/environments/RoomEnvironment.js';
export { RGBELoader } from './node_modules/three/examples/jsm/loaders/RGBELoader.js';
export { EffectComposer } from './node_modules/three/examples/jsm/postprocessing/EffectComposer.js';
export { RenderPass } from './node_modules/three/examples/jsm/postprocessing/RenderPass.js';
export { GTAOPass } from './node_modules/three/examples/jsm/postprocessing/GTAOPass.js';
export { OutputPass } from './node_modules/three/examples/jsm/postprocessing/OutputPass.js';
JS
node_modules/.bin/esbuild entry.mjs --bundle --format=esm --external:three --minify --outfile=addons.js
dest="$project/public/vendor/three-r170"
mkdir -p "$dest"
cp node_modules/three/build/three.module.min.js node_modules/three/LICENSE addons.js "$dest/"
