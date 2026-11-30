# Plan: Copy Song Link on Mobile Device (LAN Mobile Remote)

## Components & Dependencies
1. **UI Markup (`lan-server/public/index.html`)**: Add `#btn-copy` inside `.social-row` with `.icon-copy-link`, `.icon-copy-done.hidden`, and `#copy-text` ("Copy link").
2. **Styling (`lan-server/public/style.css`)**: Update `.social-row` from `repeat(2, 1fr)` to `repeat(3, 1fr)` and add `.social-btn.copied` matching `popup/popup.css`.
3. **Client Logic (`lan-server/public/app.js`)**:
   - Cache `#btn-copy`, `#copy-text`, `.icon-copy-link`, `.icon-copy-done`.
   - Track `lastRenderedTrackUrl` and `copyResetTimer`.
   - In `renderState(state)`: reset copy button when track URL changes (or when `!state?.hasTrack`), and set `btnCopy.disabled = !cleanTrackUrl(state.trackUrl)`.
   - Implement `copyTextToClipboard(text)`: try `navigator.clipboard.writeText(text)` when available; if unavailable or rejected (common on non-HTTPS `http://<lan-ip>:<port>` origins), fall back to a temporary off-screen `<textarea>` + `document.execCommand('copy')`.
   - Implement `copySongLink()` and wire `btnCopy.addEventListener('click', copySongLink)`.
4. **Tests (`tests/lan-server.test.js`)**: Add tests verifying `#btn-copy` markup, clean URL stripping, `navigator.clipboard` path, `execCommand('copy')` fallback on HTTP LAN, disabled state when `trackUrl` is absent, and reset on track change.
5. **Version & Docs (`manifest.json`, `README.md`, `README.vi.md`)**: Bump `manifest.json` patch/minor version (`1.6.1` → `1.6.2`) and mention Copy link in LAN Mobile Remote docs if applicable.

## Implementation Order
1. `lan-server/public/index.html` + `lan-server/public/style.css`
2. `lan-server/public/app.js`
3. `tests/lan-server.test.js`
4. `manifest.json` + docs + full test verification

## Risks & Mitigations
- **Non-HTTPS LAN clipboard restriction**: Mobile browsers often block `navigator.clipboard.writeText` on `http://192.168.x.x`. Mitigate with `execCommand('copy')` textarea fallback and `"Copy failed"` feedback if both fail.
- **500ms/WebSocket state updates resetting `"Copied!"` state**: Guard `resetCopyButton()` with `lastRenderedTrackUrl` diff check so state updates for the same track do not prematurely clear the `"Copied!"` indicator.
