# Spec: Live Camera QR Code Scanning for Mobile Pairing

## Assumptions

1. **Target UI**: The pairing view in `lan-server/public/index.html` and `lan-server/public/app.js` (`#btn-scan-qr`, `#qr-scanner`, `#qr-video`, `#btn-scan-cancel`).
2. **Replace photo-capture primary flow**: Tapping **Scan QR Code** (`#btn-scan-qr`) should start live video camera capture (`navigator.mediaDevices.getUserMedia`) and continuously scan video frames for a pairing QR code, rather than opening the OS photo/file picker (`#qr-file-input`).
3. **Cross-browser live decoding**: `startLiveQrScanner()` currently depends on `BarcodeDetector`, which is unavailable on iOS Safari and some mobile browsers. Drawing `<video>` frames onto an off-screen `<canvas>` and passing `ImageData` to `globalThis.scQrDecode.decodeQrFromImageData` will allow live scanning without `BarcodeDetector`.
4. **Browser `getUserMedia` Secure Context Constraint**: Mobile browsers (iOS Safari, Android Chrome) block `navigator.mediaDevices.getUserMedia` on plain `http://<lan-ip>:<port>` because a LAN IP is not a secure context. Live camera capture on a phone over LAN requires either:
   - Serving the LAN Mobile Remote over **HTTPS** (e.g., an auto-generated self-signed certificate in `lan-server/server.js`, where the user accepts the one-time browser cert warning), **or**
   - A port-forwarded/tunneled HTTPS/localhost origin.

## Objective

Replace the photo-capture QR flow in the LAN Mobile Remote with **live camera QR scanning** so users can point their phone's camera at the extension popup's QR code and pair automatically without taking and uploading a photo.

### User Story
- As a user pairing my phone with SoundCloud Multi-Play, I want tapping **Scan QR Code** to open a live camera viewfinder that automatically detects the QR code and connects, without having to snap a photo first.

## Tech Stack

- Vanilla HTML5, CSS3, ES6+ JavaScript (zero build step, zero runtime dependencies)
- Browser APIs: `navigator.mediaDevices.getUserMedia`, `HTMLCanvasElement` (`getContext('2d')`), optional `BarcodeDetector`, `globalThis.scQrDecode.decodeQrFromImageData`
- Node.js `node:test`, `node:assert/strict`, `node:vm` for automated tests

## Commands

```sh
node --test tests/extension.test.js
node --test tests/lan-server.test.js
node tests/smoke-chrome.mjs
```

## Project Structure

```text
lan-server/public/index.html   → Pairing view markup (#qr-scanner, #qr-video, #btn-scan-qr)
lan-server/public/style.css    → Live viewfinder styling (.qr-scanner, .qr-video)
lan-server/public/app.js       → Live camera stream & frame-by-frame QR decoding loop
lan-server/server.js           → (If HTTPS chosen) TLS/self-signed cert support for LAN HTTPS
tests/lan-server.test.js       → Unit/DOM tests for live QR scanner & fallback error handling
manifest.json                  → Extension version bump (SemVer) upon implementation
```

## Code Style

- Follow existing DOM & async patterns in `lan-server/public/app.js`:
  - Guard against stopped streams (`if (!qrStream) return;`) and always release media tracks in `stopQrScanner()`.
  - Keep zero external dependencies.

```js
// Frame-capture decoding fallback when BarcodeDetector is unavailable
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
ctx.drawImage(qrVideoEl, 0, 0, w, h);
const imgData = ctx.getImageData(0, 0, w, h);
const decoded = globalThis.scQrDecode.decodeQrFromImageData(imgData.data, w, h);
```

## Testing Strategy

- **Unit / DOM tests** in `tests/lan-server.test.js`:
  - Verify tapping `#btn-scan-qr` invokes `navigator.mediaDevices.getUserMedia` (not `#qr-file-input.click()`).
  - Verify live frame scanning decodes a QR code via `BarcodeDetector` when present and via `<canvas>` + `scQrDecode.decodeQrFromImageData` when `BarcodeDetector` is absent.
  - Verify successful detection stops the camera stream, populates `#pin-input`, and calls `connectWebSocket(pin)`.
  - Verify camera permission denial or insecure-context (`!navigator.mediaDevices?.getUserMedia`) shows a clear actionable error in `#pin-error`.
- **Full suite verification**: Run `tests/extension.test.js`, `tests/lan-server.test.js`, and `tests/smoke-chrome.mjs`.

## Boundaries

- **Always:**
  - Release all `MediaStreamTrack`s in `stopQrScanner()` on success, cancel, or error.
  - Support both `BarcodeDetector` (when available) and `<canvas>` + `scQrDecode.decodeQrFromImageData` for live video frames.
  - Run all test suites after implementation and bump `manifest.json` version.
- **Ask first:**
  - Adding self-signed HTTPS/TLS to `lan-server/server.js` (and `wss://` WebSocket upgrade + popup QR URL scheme change).
  - Removing `#qr-file-input` completely vs. keeping it as a secondary link/fallback.
- **Never:**
  - Add external QR scanning npm/CDN dependencies.
  - Leave camera tracks running after pairing succeeds or scanner is cancelled.

## Success Criteria

1. Tapping **Scan QR Code** starts live video capture in `#qr-video` and scans frames continuously (~200–250ms interval) without opening the OS photo picker.
2. Live scanning works both with `BarcodeDetector` and without `BarcodeDetector` (via `<canvas>` + `scQrDecode.decodeQrFromImageData`).
3. Detecting a valid pairing QR automatically stops the camera stream, fills `#pin-input`, and connects via WebSocket.
4. Tapping **Cancel Scan** stops all camera tracks and hides `#qr-scanner`.
5. If camera access is unavailable (e.g., insecure HTTP context or denied permission), `#pin-error` displays a clear message explaining why.
6. All automated tests pass.

## Resolved Decisions

1. **Server transport**: Keep `lan-server/server.js` on HTTP (Option A) so the extension bridge and pairing URLs remain unchanged without browser certificate warnings; when `navigator.mediaDevices?.getUserMedia` is unavailable (e.g., non-HTTPS LAN IP), display a clear message in `#pin-error` directing the user to enter the 6-digit PIN or use HTTPS/localhost.
2. **Photo capture removed**: Remove `#qr-file-input` and `decodeQrFromFile` so tapping **Scan QR Code** always starts live camera capture (`#qr-scanner` + `#qr-video`).
