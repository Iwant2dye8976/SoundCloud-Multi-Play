# Plan: Live Camera QR Code Scanning for Mobile Pairing

## Components & Dependencies
1. **Markup (`lan-server/public/index.html`)**: Remove `#qr-file-input` so the pairing view only has `#btn-scan-qr`, `#qr-scanner`, `#qr-video`, and `#btn-scan-cancel`.
2. **Client Logic (`lan-server/public/app.js`)**:
   - Remove `qrFileInputEl` and `decodeQrFromFile`.
   - Update `startLiveQrScanner()`:
     - Request camera via `navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })`.
     - Use `BarcodeDetector` if `'BarcodeDetector' in window`; otherwise fall back to an off-screen `<canvas>` (`ctx.drawImage(qrVideoEl, ...)` + `globalThis.scQrDecode.decodeQrFromImageData(...)`).
     - Wait for video dimensions (`videoWidth > 0 && videoHeight > 0`) before drawing to canvas.
     - On valid PIN detection, call `stopQrScanner()`, populate `pinInputEl.value`, and call `connectWebSocket(pin)`.
   - Update `btnScanQr` click handler:
     - If `!navigator.mediaDevices?.getUserMedia`, show a clear message in `#pin-error` (`Live camera requires HTTPS or localhost. Enter the 6-digit PIN above.`).
     - Otherwise call `startLiveQrScanner()`, and on error (e.g., permission denied), call `stopQrScanner()` and show an actionable message in `#pin-error`.
3. **Tests (`tests/lan-server.test.js`)**:
   - Verify `#qr-file-input` is removed from `lan-server/public/index.html`.
   - Test live QR scanning with `BarcodeDetector` and with `<canvas>` + `scQrDecode.decodeQrFromImageData` fallback.
   - Test error message when `getUserMedia` is unavailable or rejects.
4. **Version (`manifest.json`)**: Bump `"version"` (`1.7.0` -> `1.7.1` or `1.8.0` — behavior change -> `1.8.0`).

## Implementation Order
1. `lan-server/public/index.html`
2. `lan-server/public/app.js`
3. `tests/lan-server.test.js`
4. `manifest.json` + full verification
