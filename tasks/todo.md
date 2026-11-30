# Tasks: Copy Song Link on Mobile Device

- [x] Task: Add `#btn-copy` markup and `.social-row` / `.social-btn.copied` styles
  - Acceptance: `.social-row` has 3 equal columns (`Like`, `Follow`, `Copy link`) with `#btn-copy`, `#copy-text`, `.icon-copy-link`, `.icon-copy-done`, and `.social-btn.copied` green feedback styling.
  - Verify: Inspect `lan-server/public/index.html` and `lan-server/public/style.css`.
  - Files: `lan-server/public/index.html`, `lan-server/public/style.css`

- [x] Task: Implement `copySongLink()` with LAN HTTP clipboard fallback and state sync
  - Acceptance: Tapping `#btn-copy` copies `latestState.trackUrl.split('?')[0]`, falls back to `execCommand('copy')` when `navigator.clipboard` is unavailable/rejected, shows `"Copied!"` or `"Copy failed"` for ~1.8s, disables button when `trackUrl` is missing, and resets on track change.
  - Verify: Unit tests in `tests/lan-server.test.js`.
  - Files: `lan-server/public/app.js`

- [x] Task: Add automated tests and run full verification suite
  - Acceptance: `tests/lan-server.test.js` covers markup, clipboard primary + fallback paths, error state, disabled state, and track-change reset; `extension.test.js`, `lan-server.test.js`, and `smoke-chrome.mjs` all pass.
  - Verify: `node --test tests/extension.test.js`, `node --test tests/lan-server.test.js`, `node tests/smoke-chrome.mjs`.
  - Files: `tests/lan-server.test.js`

- [x] Task: Bump extension version and align docs
  - Acceptance: `manifest.json` version bumped (`1.6.1` -> `1.6.2`) and `README.md` / `README.vi.md` updated if needed; all tests re-verified.
  - Verify: `node --test tests/extension.test.js` and `node --test tests/lan-server.test.js`.
  - Files: `manifest.json`, `README.md`, `README.vi.md`
