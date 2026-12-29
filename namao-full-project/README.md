# Namao
Chrome extension that lists and saves the media and files on a page.

- `extension/`: what is loaded in Chrome and zipped for the store
- `src/media-lib.js`: the parts used from Mediabunny (MPL-2.0); `npm install && npm run build` writes `extension/lib/media.js`
- `store/`: listing text, privacy policy, images
- `test/e2e.mjs`: browser test

Try it: chrome://extensions, turn on Developer mode, Load unpacked, choose `extension/`.
For an update, raise `version` in `extension/manifest.json` and zip the contents of `extension/`.
