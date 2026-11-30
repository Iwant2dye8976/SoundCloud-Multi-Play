# Spec: Copy Song Link on Mobile Device (LAN Mobile Remote)

## Assumptions

1. "Mobile device" refers to the **LAN Mobile Remote** web app served by `lan-server/server.js` (`lan-server/public/index.html`, `app.js`, `style.css`), not a separate native mobile app.
2. The copied link should match the desktop popup's `copySongLink()` behavior: the current track's `state.trackUrl` stripped of query parameters (`trackUrl.split('?')[0]`), disabled/unavailable when no valid `trackUrl` is present.
3. Because the LAN Mobile Remote is served over plain HTTP on a local network (`http://<lan-ip>:<port>`), `navigator.clipboard.writeText` may be unavailable or rejected in mobile browsers due to non-secure context restrictions; a fallback (e.g., hidden `<textarea>` + `document.execCommand('copy')`) is required so copying works reliably on iOS Safari and Android Chrome.
4. No changes are needed to `lan-server/server.js` or the Chrome extension content scripts, because `latestState.trackUrl` is already broadcast to connected mobile clients.

## Objective

Add a **Copy link** button to the LAN Mobile Remote player UI (`lan-server/public/`) so users controlling SoundCloud from their phone can copy the currently playing track's clean URL to their mobile clipboard with one tap, matching the desktop popup's `.social-row` experience.

### User Story
- As a user using the LAN Mobile Remote on my phone, I want to tap a **Copy link** button next to **Like** and **Follow** so I can quickly share or save the currently playing SoundCloud track URL.

## Tech Stack

- Vanilla HTML5, CSS3, and ES6+ JavaScript (zero build step, zero runtime dependencies)
- Node.js built-in test runner (`node:test`, `node:assert/strict`, `node:vm`) for automated tests
- Target browsers: Modern mobile browsers (iOS Safari, Android Chrome) over LAN HTTP (`http://<lan-ip>:<port>`)

## Commands

```sh
node --test tests/extension.test.js
node --test tests/lan-server.test.js
node tests/smoke-chrome.mjs
```

## Project Structure

```text
lan-server/public/index.html   → Mobile remote markup (add #btn-copy in .social-row)
lan-server/public/style.css    → Mobile remote styles (.social-row, .social-btn.copied)
lan-server/public/app.js       → Mobile remote logic (copySongLink, resetCopyButton, state sync)
tests/lan-server.test.js       → Unit/integration tests for LAN server & mobile remote
manifest.json                  → Extension version bump (SemVer) upon implementation
README.md / README.vi.md       → User-facing docs alignment if needed
```

## Code Style

- Follow existing DOM & event patterns in `lan-server/public/app.js` and `popup/popup.js`:
  - Cache element references at the top of `app.js` via `document.getElementById(...)`.
  - Use `classList.toggle` / `textContent` (never `innerHTML`).
  - Keep CSS consistent with `.social-row` and `.social-btn` in `lan-server/public/style.css` (touch-friendly sizing).

```js
// Example pattern matching popup/popup.js
function resetCopyButton() {
  clearTimeout(copyResetTimer);
  copyResetTimer = null;
  btnCopy.classList.remove('copied');
  iconCopyLink.classList.remove('hidden');
  iconCopyDone.classList.add('hidden');
  copyTextEl.textContent = 'Copy link';
}
```

## Testing Strategy

- **Unit / DOM tests** in `tests/lan-server.test.js`:
  - Verify `#btn-copy` exists in `lan-server/public/index.html` with expected icon/label elements.
  - Verify `copySongLink()` strips query parameters (`?in=...`), handles missing `trackUrl`, uses `navigator.clipboard.writeText` when available, falls back to `document.execCommand('copy')` when `navigator.clipboard` is unavailable/throws, updates button state (`Copied!` / `Copy failed`), and resets on track change.
- **Full suite verification**:
  - Run `node --test tests/extension.test.js`, `node --test tests/lan-server.test.js`, and `node tests/smoke-chrome.mjs`.
- **Manual check**: Open LAN Mobile Remote on a mobile browser over `http://<lan-ip>:<port>` and tap **Copy link** to confirm the URL is placed on the device clipboard.

## Boundaries

- **Always:**
  - Strip query parameters from `trackUrl` (`trackUrl.split('?')[0]`) before copying, matching `popup/popup.js`.
  - Reset the copied visual state when the active track changes or after ~1.8s.
  - Disable `#btn-copy` when `latestState?.trackUrl` is empty/missing.
  - Run all test suites after implementation and bump `manifest.json` version.
- **Ask first:**
  - Changing `.social-row` layout from a single 3-column row to a 2x2 grid or adding a Web Share API (`navigator.share`) button instead of / alongside clipboard copy.
  - Modifying `lan-server/server.js` WebSocket/HTTP protocol.
- **Never:**
  - Use `innerHTML` or inline `<script>` / event handlers.
  - Add external runtime dependencies.
  - Remove or relax existing tests.

## Success Criteria

1. **UI parity**: `.social-row` in `lan-server/public/index.html` displays **Like**, **Follow**, and **Copy link** (`#btn-copy`) cleanly on mobile viewports without overflow or clipping.
2. **Clean URL copy**: Tapping **Copy link** copies `latestState.trackUrl.split('?')[0]` to the clipboard.
3. **LAN HTTP compatibility**: Copying succeeds both when `navigator.clipboard.writeText` is available and on non-HTTPS LAN origins where only `document.execCommand('copy')` works.
4. **Visual feedback & state**: Button shows a checkmark + `"Copied!"` (or `"Copy failed"` on error) for ~1.8s, resets on track switch, and is disabled when no `trackUrl` is available.
5. **Automated tests pass**: All tests in `tests/extension.test.js`, `tests/lan-server.test.js`, and `tests/smoke-chrome.mjs` pass.

## Open Questions

1. **Button action**: Should tapping it strictly copy the link to clipboard (matching the desktop popup's **Copy link** button), or would you also want native mobile share (`navigator.share`) if supported?
2. **Layout on narrow screens**: Keeping **Like**, **Follow**, and **Copy link** in one 3-column row (`grid-template-columns: repeat(3, 1fr)`) vs. wrapping—do you prefer a single 3-button row?
