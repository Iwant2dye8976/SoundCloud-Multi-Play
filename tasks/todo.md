# Tasks: Live Camera QR Code Scanning

- [x] Task: Remove `#qr-file-input` from `lan-server/public/index.html`
  - Acceptance: `#qr-file-input` is removed; `#qr-scanner`, `#qr-video`, and `#btn-scan-cancel` remain intact.
  - Verify: Inspect `lan-server/public/index.html`.
  - Files: `lan-server/public/index.html`

- [x] Task: Implement cross-browser live QR capture in `lan-server/public/app.js`
  - Acceptance: `btnScanQr` starts `startLiveQrScanner()` using `BarcodeDetector` or `<canvas>` + `scQrDecode.decodeQrFromImageData` fallback, stops tracks cleanly on match/cancel/error, and shows clear `#pin-error` messages when camera is unavailable or denied.
  - Verify: Unit tests in `tests/lan-server.test.js`.
  - Files: `lan-server/public/app.js`

- [x] Task: Add live QR tests and run full verification suite
  - Acceptance: `tests/lan-server.test.js` verifies live QR capture (both `BarcodeDetector` and canvas fallback) and error handling; `extension.test.js`, `lan-server.test.js`, and `smoke-chrome.mjs` pass.
  - Verify: `node --test tests/extension.test.js tests/lan-server.test.js` and `node tests/smoke-chrome.mjs`.
  - Files: `tests/lan-server.test.js`

- [x] Task: Bump extension version
  - Acceptance: `manifest.json` version bumped (`1.7.0` -> `1.8.0`) and all tests re-verified.
  - Verify: `node --test tests/extension.test.js tests/lan-server.test.js`.
  - Files: `manifest.json`
