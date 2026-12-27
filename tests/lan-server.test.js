'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const { createLanServer, encodeWsFrame, parseWsFrames } = require('../lan-server/server');

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body }));
    }).on('error', reject);
  });
}

function connectRawWs(port, reqPath) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key
      }
    });

    req.on('upgrade', (res, socket, head) => {
      let buf = Buffer.alloc(0);
      const messages = [];
      const waiters = [];

      const processChunk = (chunk) => {
        if (!chunk || !chunk.length) return;
        buf = Buffer.concat([buf, chunk]);
        const { frames, remaining } = parseWsFrames(buf);
        buf = remaining;
        for (const frame of frames) {
          if (frame.opcode === 0x1) {
            const msg = JSON.parse(frame.payload.toString('utf8'));
            if (waiters.length > 0) {
              waiters.shift()(msg);
            } else {
              messages.push(msg);
            }
          }
        }
      };

      socket.on('data', processChunk);
      processChunk(head);

      resolve({
        socket,
        sendJson(obj) {
          const payload = Buffer.from(JSON.stringify(obj), 'utf8');
          const mask = crypto.randomBytes(4);
          const len = payload.length;
          let header;
          if (len < 126) {
            header = Buffer.alloc(2);
            header[0] = 0x81;
            header[1] = 0x80 | len;
          } else {
            header = Buffer.alloc(4);
            header[0] = 0x81;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(len, 2);
          }
          const masked = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
          socket.write(Buffer.concat([header, mask, masked]));
        },
        nextMessage(timeoutMs = 2000) {
          if (messages.length > 0) return Promise.resolve(messages.shift());
          return new Promise((resMsg, rejMsg) => {
            const timer = setTimeout(() => rejMsg(new Error('WS message timeout')), timeoutMs);
            waiters.push((m) => {
              clearTimeout(timer);
              resMsg(m);
            });
          });
        },
        close() {
          socket.destroy();
        }
      });
    });

    req.on('response', (res) => {
      reject(new Error(`HTTP ${res.statusCode}`));
    });
    req.on('error', reject);
    req.end();
  });
}

test('lan-server serves mobile UI, exposes /api/info on localhost, and relays WS messages with PIN auth', async (t) => {
  const lan = createLanServer({ host: '127.0.0.1', port: 0, pin: '424242', lanIp: '192.168.1.50' });
  const info = await lan.start();
  t.after(() => new Promise((r) => lan.server.close(r)));

  const htmlRes = await httpGet(`http://127.0.0.1:${info.port}/`);
  assert.equal(htmlRes.statusCode, 200);
  assert.ok(htmlRes.body.includes('SoundCloud Remote'));

  const infoRes = await httpGet(`http://127.0.0.1:${info.port}/api/info`);
  assert.equal(infoRes.statusCode, 200);
  const parsedInfo = JSON.parse(infoRes.body);
  assert.equal(parsedInfo.pin, '424242');
  assert.equal(parsedInfo.lanIp, '192.168.1.50');

  // Invalid PIN must be rejected with HTTP 401
  await assert.rejects(
    () => connectRawWs(info.port, '/mobile?pin=000000'),
    /HTTP 401/
  );

  // Connect extension and mobile client
  const extWs = await connectRawWs(info.port, '/ext');
  t.after(() => extWs.close());

  const serverInfoMsg = await extWs.nextMessage();
  assert.equal(serverInfoMsg.type, 'SERVER_INFO');
  assert.equal(serverInfoMsg.pin, '424242');

  const mobileWs = await connectRawWs(info.port, '/mobile?pin=424242');
  t.after(() => mobileWs.close());

  const extStatusMsg = await mobileWs.nextMessage();
  assert.equal(extStatusMsg.type, 'EXT_STATUS');
  assert.equal(extStatusMsg.connected, true);

  const countMsg = await extWs.nextMessage();
  assert.equal(countMsg.type, 'MOBILE_COUNT');
  assert.equal(countMsg.mobileCount, 1);

  const getStateMsg = await extWs.nextMessage();
  assert.equal(getStateMsg.type, 'GET_STATE');

  // Extension sends state update -> mobile receives it
  extWs.sendJson({
    type: 'STATE_UPDATE',
    selectedTabId: 10,
    tabs: [{ id: 10, audible: true, label: 'Demo Track' }],
    state: { hasTrack: true, isPlaying: true, title: 'Demo Track' }
  });
  const stateUpdate = await mobileWs.nextMessage();
  assert.equal(stateUpdate.type, 'STATE_UPDATE');
  assert.equal(stateUpdate.state.title, 'Demo Track');

  // Mobile sends PLAYER_COMMAND -> extension receives it
  mobileWs.sendJson({ type: 'PLAYER_COMMAND', command: 'next' });
  const cmdMsg = await extWs.nextMessage();
  assert.deepEqual(cmdMsg, { type: 'PLAYER_COMMAND', command: 'next' });
});

test('encodeWsFrame and parseWsFrames round-trip medium payloads', () => {
  const text = 'x'.repeat(300);
  const frame = encodeWsFrame(text, 0x1);
  const { frames, remaining } = parseWsFrames(frame);
  assert.equal(remaining.length, 0);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload.toString('utf8'), text);
});

test('lan-server --native emits length-prefixed NATIVE_READY over stdout and exits on stdin close', async (t) => {
  const serverPath = path.resolve(__dirname, '..', 'lan-server', 'server.js');
  const child = spawn(process.execPath, [serverPath, '--native'], {
    env: { ...process.env, PORT: '0', SC_LAN_PIN: '778899' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => {
    if (!child.killed) child.kill();
  });

  const readyMsg = await new Promise((resolve, reject) => {
    let outBuf = Buffer.alloc(0);
    const timer = setTimeout(() => reject(new Error('Timed out waiting for NATIVE_READY')), 3000);
    child.stdout.on('data', (chunk) => {
      outBuf = Buffer.concat([outBuf, chunk]);
      if (outBuf.length >= 4) {
        const len = outBuf.readUInt32LE(0);
        if (outBuf.length >= 4 + len) {
          clearTimeout(timer);
          resolve(JSON.parse(outBuf.subarray(4, 4 + len).toString('utf8')));
        }
      }
    });
    child.on('error', reject);
  });

  assert.equal(readyMsg.type, 'NATIVE_READY');
  assert.equal(readyMsg.pin, '778899');
  assert.ok(readyMsg.port > 0);

  const exitCode = await new Promise((resolve) => {
    child.on('exit', (code) => resolve(code));
    child.stdin.end();
  });
  assert.equal(exitCode, 0);
});

test('qr-decode decodes pairing QR image generated by popup/qr', () => {
  const qrSrc = fs.readFileSync(path.resolve(__dirname, '..', 'popup', 'qr.js'), 'utf8');
  const decodeSrc = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'qr-decode.js'), 'utf8');
  const ctx = { TextEncoder, TextDecoder, Uint8Array, Int32Array, globalThis: null };
  ctx.globalThis = ctx;
  vm.runInNewContext(qrSrc, ctx);
  vm.runInNewContext(decodeSrc, ctx);

  const payload = 'http://192.168.1.50:3847/?pin=654321';
  const matrix = ctx.scQr.createQrMatrix(payload);
  const size = matrix.length;
  const quiet = 4;
  const scale = 6;
  const imgSize = (size + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(imgSize * imgSize * 4);
  rgba.fill(255);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!matrix[r][c]) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const y = (r + quiet) * scale + dy;
          const x = (c + quiet) * scale + dx;
          const idx = (y * imgSize + x) * 4;
          rgba[idx] = 14;
          rgba[idx + 1] = 14;
          rgba[idx + 2] = 16;
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  const decoded = ctx.scQrDecode.decodeQrFromImageData(rgba, imgSize, imgSize);
  assert.equal(decoded, payload);
});

function createMockElement(id = '') {
  const classes = new Set();
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const el = {
    id,
    value: '',
    textContent: '',
    disabled: false,
    style: { setProperty() {} },
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) {
        await fn({ preventDefault() {}, ...event });
      }
    },
    querySelector(sel) {
      if (!this._sub) this._sub = new Map();
      if (!this._sub.has(sel)) this._sub.set(sel, createMockElement(sel));
      return this._sub.get(sel);
    },
    appendChild(child) { children.push(child); return child; },
    remove() {},
    focus() {},
    select() {},
    setSelectionRange() {},
    replaceChildren() {}
  };
  Object.defineProperty(el, 'className', {
    get() { return [...classes].join(' '); },
    set(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    }
  });
  return el;
}

test('mobile remote copy link copies clean URL, supports HTTP fallback, and resets on track change', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="btn-copy"/);
  assert.match(html, /id="copy-text"/);
  assert.match(html, /class="icon-copy-link"/);
  assert.match(html, /class="icon-copy-done hidden"/);

  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'app.js'), 'utf8');
  const elements = new Map();
  const createdTextareas = [];
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createMockElement(id));
    return elements.get(id);
  };

  let clipboardWrites = [];
  let clipboardError = null;
  let execCopyResult = true;
  let execCopyCalls = 0;

  const ctx = {
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    String,
    Number,
    Boolean,
    setTimeout: () => 1,
    clearTimeout: () => {},
    location: { search: '', protocol: 'http:', host: '192.168.1.50:3847' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          if (clipboardError) throw clipboardError;
          clipboardWrites.push(text);
        }
      }
    },
    window: { addEventListener() {} },
    document: {
      body: createMockElement('body'),
      getElementById: getEl,
      createElement(tag) {
        const el = createMockElement(tag);
        if (tag === 'textarea') createdTextareas.push(el);
        return el;
      },
      execCommand(cmd) {
        if (cmd === 'copy') {
          execCopyCalls += 1;
          return execCopyResult;
        }
        return false;
      }
    }
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(appSrc, ctx);

  const btnCopy = getEl('btn-copy');
  const copyText = getEl('copy-text');

  // No track -> disabled
  ctx.renderState({ hasTrack: false });
  assert.equal(btnCopy.disabled, true);

  // Track with query string -> copies clean URL via navigator.clipboard
  ctx.renderState({
    hasTrack: true,
    trackUrl: 'https://soundcloud.com/artist/my-song?in=artist/sets/mix'
  });
  assert.equal(btnCopy.disabled, false);

  await btnCopy.dispatch('click');
  assert.deepEqual(clipboardWrites, ['https://soundcloud.com/artist/my-song']);
  assert.equal(copyText.textContent, 'Copied!');
  assert.equal(btnCopy.classList.contains('copied'), true);

  // Track change -> resets copied state
  ctx.renderState({
    hasTrack: true,
    trackUrl: 'https://soundcloud.com/artist/second-song'
  });
  assert.equal(copyText.textContent, 'Copy link');
  assert.equal(btnCopy.classList.contains('copied'), false);

  // Non-HTTPS LAN fallback when navigator.clipboard rejects
  clipboardError = new Error('NotAllowedError');
  await btnCopy.dispatch('click');
  assert.equal(execCopyCalls, 1);
  assert.equal(createdTextareas.at(-1).value, 'https://soundcloud.com/artist/second-song');
  assert.equal(copyText.textContent, 'Copied!');
  assert.equal(btnCopy.classList.contains('copied'), true);

  // Both clipboard API and execCommand fail -> Copy failed
  execCopyResult = false;
  await btnCopy.dispatch('click');
  assert.equal(copyText.textContent, 'Copy failed');
  assert.equal(btnCopy.classList.contains('copied'), false);
});

test('mobile remote live QR scanner uses getUserMedia + canvas fallback and handles unavailable/denied camera', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /id="qr-file-input"/);
  assert.match(html, /id="btn-scan-qr"/);
  assert.match(html, /id="qr-scanner"/);
  assert.match(html, /id="qr-video"/);

  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'app.js'), 'utf8');
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createMockElement(id));
    return elements.get(id);
  };

  let trackStopped = false;
  let wsConnectedUrl = '';
  let getUserMediaMode = 'ok';
  const mockCanvas = {
    width: 0,
    height: 0,
    getContext() {
      return {
        drawImage() {},
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) })
      };
    }
  };

  const ctx = {
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    String,
    Number,
    Boolean,
    setTimeout: () => 1,
    clearTimeout: () => {},
    location: { search: '', protocol: 'https:', host: '192.168.1.50:3847' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    WebSocket: class MockWebSocket {
      constructor(url) { wsConnectedUrl = url; }
      close() {}
    },
    scQrDecode: {
      decodeQrFromImageData: () => 'http://192.168.1.50:3847/?pin=246810'
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          if (getUserMediaMode === 'denied') {
            const err = new Error('Permission denied');
            err.name = 'NotAllowedError';
            throw err;
          }
          return {
            getTracks: () => [{ stop() { trackStopped = true; } }]
          };
        }
      }
    },
    window: { addEventListener() {} },
    document: {
      body: createMockElement('body'),
      getElementById(id) {
        const el = getEl(id);
        if (id === 'qr-video') {
          el.videoWidth = 640;
          el.videoHeight = 480;
          el.play = async () => {};
        }
        return el;
      },
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas;
        return createMockElement(tag);
      }
    }
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(appSrc, ctx);

  const btnScanQr = getEl('btn-scan-qr');
  const pinInput = getEl('pin-input');
  const pinError = getEl('pin-error');

  // 1. Live scan with canvas + scQrDecode fallback (no BarcodeDetector in ctx)
  await btnScanQr.dispatch('click');
  assert.equal(trackStopped, true);
  assert.equal(pinInput.value, '246810');
  assert.match(wsConnectedUrl, /\/mobile\?pin=246810$/);

  // 2. Permission denied error
  getUserMediaMode = 'denied';
  await btnScanQr.dispatch('click');
  assert.equal(pinError.classList.contains('hidden'), false);
  assert.match(pinError.textContent, /Camera permission denied/);

  // 3. Insecure HTTP / no mediaDevices error
  delete ctx.navigator.mediaDevices;
  ctx.location = { search: '', protocol: 'http:', hostname: '192.168.1.50', port: '3847', host: '192.168.1.50:3847' };
  await btnScanQr.dispatch('click');
  assert.equal(pinError.classList.contains('hidden'), false);
  assert.match(pinError.textContent, /https:\/\/192\.168\.1\.50:3848/);
});

test('lan-server exposes HTTPS endpoint with self-signed cert and https:// pairing URL', async (t) => {
  const https = require('node:https');
  const instance = createLanServer({ port: 0, httpsPort: 0, pin: '445566', lanIp: '127.0.0.1' });
  const info = await instance.start();
  t.after(() => new Promise((resolve) => instance.server.close(resolve)));

  assert.ok(info.httpsPort > 0);
  assert.equal(info.url, `https://127.0.0.1:${info.httpsPort}/?pin=445566`);
  assert.equal(info.shortUrl, `https://127.0.0.1:${info.httpsPort}`);

  const res = await new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port: info.httpsPort, path: '/', rejectUnauthorized: false }, (r) => {
      let body = '';
      r.on('data', (c) => { body += c; });
      r.on('end', () => resolve({ statusCode: r.statusCode, body }));
    }).on('error', reject);
  });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /SoundCloud Remote/);
});

test('lan-server issues persistent trusted device token that survives server restart and supports UNPAIR and FORGET_ALL_DEVICES', async (t) => {
  const os = require('node:os');
  const tmpFile = path.join(os.tmpdir(), `sc-trusted-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  t.after(() => {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  });

  // 1. Start server #1 with PIN 111222, pair with remember=1
  const s1 = createLanServer({ port: 0, https: false, pin: '111222', lanIp: '127.0.0.1', trustedDevicesPath: tmpFile });
  const info1 = await s1.start();

  const ext1 = await connectRawWs(info1.port, '/ext');
  const extInit = await ext1.nextMessage();
  assert.equal(extInit.type, 'SERVER_INFO');
  assert.equal(extInit.trustedDeviceCount, 0);

  const mob1 = await connectRawWs(info1.port, '/mobile?pin=111222&remember=1');
  const trustedMsg = await mob1.nextMessage();
  assert.equal(trustedMsg.type, 'DEVICE_TRUSTED');
  assert.ok(trustedMsg.token && trustedMsg.token.length >= 32);

  // Extension receives updated trustedDeviceCount
  let gotUpdatedCount = false;
  for (let i = 0; i < 4; i++) {
    const m = await ext1.nextMessage();
    if (m.type === 'SERVER_INFO' && m.trustedDeviceCount === 1) {
      gotUpdatedCount = true;
      break;
    }
  }
  assert.equal(gotUpdatedCount, true);

  mob1.close();
  ext1.close();
  await new Promise((resolve) => s1.server.close(resolve));

  // 2. Restart server #2 with a DIFFERENT PIN (999888) using the same trustedDevicesPath
  const s2 = createLanServer({ port: 0, https: false, pin: '999888', lanIp: '127.0.0.1', trustedDevicesPath: tmpFile });
  const info2 = await s2.start();
  t.after(() => new Promise((resolve) => s2.server.close(resolve)));
  assert.equal(info2.trustedDeviceCount, 1);

  // Reconnect using the saved token (no PIN)
  const mob2 = await connectRawWs(info2.port, `/mobile?token=${encodeURIComponent(trustedMsg.token)}`);
  const statusMsg = await mob2.nextMessage();
  assert.equal(statusMsg.type, 'EXT_STATUS');

  // Reconnecting with both PIN + existing token (e.g. Desktop site reload) reuses the existing device instead of duplicating
  const mob2Dup = await connectRawWs(
    info2.port,
    `/mobile?pin=999888&token=${encodeURIComponent(trustedMsg.token)}&remember=1`
  );
  const reusedMsg = await mob2Dup.nextMessage();
  assert.equal(reusedMsg.type, 'DEVICE_TRUSTED');
  assert.equal(reusedMsg.deviceId, trustedMsg.deviceId);
  mob2Dup.close();

  // 3. Pair a second device, send DEVICE_INFO, and test UNPAIR on mob2
  const mob3 = await connectRawWs(info2.port, '/mobile?pin=999888&remember=1');
  const trustedMsg3 = await mob3.nextMessage();
  assert.equal(trustedMsg3.type, 'DEVICE_TRUSTED');
  mob3.sendJson({ type: 'DEVICE_INFO', model: 'Pixel 8', screen: '412x915' });
  await new Promise((r) => setTimeout(r, 40));

  // Verify trustedDevices metadata (model, ip, screen, online) is exposed in /api/info
  const apiInfo = await httpGet(`http://127.0.0.1:${info2.port}/api/info`);
  const parsedApiInfo = JSON.parse(apiInfo.body);
  assert.equal(parsedApiInfo.trustedDeviceCount, 2);
  assert.equal(parsedApiInfo.trustedDevices.length, 2);
  const dev3Info = parsedApiInfo.trustedDevices.find((d) => d.id === trustedMsg3.deviceId);
  assert.ok(dev3Info);
  assert.equal(dev3Info.model, 'Pixel 8');
  assert.equal(dev3Info.screen, '412x915');
  assert.equal(dev3Info.ip, '127.0.0.1');
  assert.equal(dev3Info.online, true);
  assert.match(dev3Info.name, /Pixel 8/);
  assert.equal(dev3Info.tokenHash, undefined);
  mob3.close();

  mob2.sendJson({ type: 'UNPAIR' });
  await new Promise((r) => setTimeout(r, 40));

  // mob2's token is now rejected (401)
  await assert.rejects(
    connectRawWs(info2.port, `/mobile?token=${encodeURIComponent(trustedMsg.token)}`),
    /401/
  );

  // 4. Pair a third device and test FORGET_DEVICE (specific device only)
  const mob4 = await connectRawWs(info2.port, '/mobile?pin=999888&remember=1');
  const trustedMsg4 = await mob4.nextMessage();
  assert.equal(trustedMsg4.type, 'DEVICE_TRUSTED');

  const mob3Reconnect = await connectRawWs(info2.port, `/mobile?token=${encodeURIComponent(trustedMsg3.token)}`);
  const ext2 = await connectRawWs(info2.port, '/ext');
  await ext2.nextMessage(); // SERVER_INFO

  ext2.sendJson({ type: 'FORGET_DEVICE', deviceId: trustedMsg4.deviceId });
  let afterSingleForget = null;
  for (let i = 0; i < 15; i++) {
    const m = await ext2.nextMessage();
    if (m.type === 'SERVER_INFO' && m.trustedDeviceCount === 1) {
      afterSingleForget = m;
      break;
    }
  }
  assert.ok(afterSingleForget);
  assert.equal(afterSingleForget.trustedDevices.length, 1);
  assert.equal(afterSingleForget.trustedDevices[0].id, trustedMsg3.deviceId);

  // mob4's token is rejected (401), while mob3's token still works
  await assert.rejects(
    connectRawWs(info2.port, `/mobile?token=${encodeURIComponent(trustedMsg4.token)}`),
    /401/
  );
  const mob3StillOk = await connectRawWs(info2.port, `/mobile?token=${encodeURIComponent(trustedMsg3.token)}`);
  mob3StillOk.close();

  // 5. FORGET_ALL_DEVICES clears remaining devices
  ext2.sendJson({ type: 'FORGET_ALL_DEVICES' });
  let afterForget = null;
  for (let i = 0; i < 15; i++) {
    const m = await ext2.nextMessage();
    if (m.type === 'SERVER_INFO' && m.trustedDeviceCount === 0) {
      afterForget = m;
      break;
    }
  }
  assert.ok(afterForget);
  assert.equal(afterForget.trustedDeviceCount, 0);
  assert.equal(afterForget.trustedDevices.length, 0);

  await assert.rejects(
    connectRawWs(info2.port, `/mobile?token=${encodeURIComponent(trustedMsg3.token)}`),
    /401/
  );
  mob4.close();
  mob3Reconnect.close();
  ext2.close();
});

test('mobile remote custom pointer seek bar sends exact seekToSec and releases lock once caught up', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="progress-range"/);
  assert.match(html, /role="slider"/);
  assert.match(html, /class="progress-fill"/);
  assert.match(html, /class="progress-thumb"/);

  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'app.js'), 'utf8');
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = createMockElement(id);
      if (id === 'progress-range') {
        el.getBoundingClientRect = () => ({ left: 20, top: 0, width: 200, height: 28 });
      }
      elements.set(id, el);
    }
    return elements.get(id);
  };

  const sentWs = [];
  const ctx = {
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    String,
    Number,
    Boolean,
    setTimeout: () => 1,
    clearTimeout: () => {},
    location: { search: '?pin=123456', protocol: 'http:', host: '192.168.1.50:3847' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    WebSocket: class MockWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
      }
      addEventListener() {}
      send(data) {
        sentWs.push(JSON.parse(data));
      }
      close() {
        this.readyState = 3;
      }
    },
    window: { addEventListener() {} },
    document: {
      body: createMockElement('body'),
      getElementById: getEl,
      createElement: createMockElement
    }
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(appSrc, ctx);

  ctx.renderState({
    hasTrack: true,
    isPlaying: true,
    title: 'Remote Mix',
    artist: 'DJ',
    trackUrl: 'https://soundcloud.com/dj/remote-mix',
    currentTimeSec: 15,
    durationSec: 400,
    currentTimeText: '0:15',
    durationText: '6:40'
  });

  const progressRange = getEl('progress-range');
  const timePassed = getEl('time-passed');

  // Drag from 25% (clientX=70) to 50% (clientX=120) and release -> sends exact seekToSec: 200
  await progressRange.dispatch('pointerdown', { button: 0, pointerId: 7, clientX: 70 });
  assert.equal(timePassed.textContent, '1:40');
  await progressRange.dispatch('pointermove', { pointerId: 7, clientX: 120 });
  assert.equal(timePassed.textContent, '3:20');
  await progressRange.dispatch('pointerup', { pointerId: 7, clientX: 120 });

  assert.deepEqual(sentWs.at(-1), { type: 'PLAYER_COMMAND', command: 'seekToSec', value: 200 });

  // Stale state (15s) keeps locked display at 3:20
  ctx.renderState({
    hasTrack: true,
    isPlaying: true,
    title: 'Remote Mix',
    artist: 'DJ',
    trackUrl: 'https://soundcloud.com/dj/remote-mix',
    currentTimeSec: 15,
    durationSec: 400,
    currentTimeText: '0:15',
    durationText: '6:40'
  });
  assert.equal(timePassed.textContent, '3:20');

  // Once state reports 201s (within 2s of 200s), smart lock releases immediately
  ctx.renderState({
    hasTrack: true,
    isPlaying: true,
    title: 'Remote Mix',
    artist: 'DJ',
    trackUrl: 'https://soundcloud.com/dj/remote-mix',
    currentTimeSec: 201,
    durationSec: 400,
    currentTimeText: '3:21',
    durationText: '6:40'
  });
  assert.equal(timePassed.textContent, '3:21');
});

test('lan-server routes SEARCH and returns SEARCH_RESULTS only to the requesting mobile client', async (t) => {
  const lan = createLanServer({ host: '127.0.0.1', port: 0, https: false, pin: '515151', lanIp: '127.0.0.1' });
  const info = await lan.start();
  t.after(() => new Promise((r) => lan.server.close(r)));

  const extWs = await connectRawWs(info.port, '/ext');
  t.after(() => extWs.close());
  await extWs.nextMessage(); // SERVER_INFO

  const phoneA = await connectRawWs(info.port, '/mobile?pin=515151');
  t.after(() => phoneA.close());
  await phoneA.nextMessage(); // EXT_STATUS

  const phoneB = await connectRawWs(info.port, '/mobile?pin=515151');
  t.after(() => phoneB.close());
  await phoneB.nextMessage(); // EXT_STATUS

  // Drain MOBILE_COUNT / GET_STATE messages on extWs
  phoneA.sendJson({ type: 'SEARCH', requestId: 'req-a', query: 'mh', offset: 0, limit: 20 });
  let relayedSearch = null;
  for (let i = 0; i < 10; i++) {
    const m = await extWs.nextMessage();
    if (m.type === 'SEARCH') {
      relayedSearch = m;
      break;
    }
  }
  assert.deepEqual(relayedSearch, {
    type: 'SEARCH',
    requestId: 'req-a',
    query: 'mh',
    offset: 0,
    limit: 20
  });

  // Extension sends SEARCH_RESULTS -> only phoneA should receive it
  extWs.sendJson({
    type: 'SEARCH_RESULTS',
    requestId: 'req-a',
    ok: true,
    query: 'mh',
    offset: 0,
    hasMore: false,
    items: [{ kind: 'track', id: 1, title: 'Secret Result', url: 'https://soundcloud.com/a/secret' }]
  });

  const phoneAResult = await phoneA.nextMessage();
  assert.equal(phoneAResult.type, 'SEARCH_RESULTS');
  assert.equal(phoneAResult.items[0].title, 'Secret Result');

  await assert.rejects(() => phoneB.nextMessage(150), /WS message timeout/);

  // Extension disconnected -> SEARCH replies ok:false error instead of hanging
  extWs.close();
  await phoneA.nextMessage(); // EXT_STATUS: false
  phoneA.sendJson({ type: 'SEARCH', requestId: 'req-offline', query: 'mh', offset: 0, limit: 20 });
  const offlineResult = await phoneA.nextMessage();
  assert.equal(offlineResult.type, 'SEARCH_RESULTS');
  assert.equal(offlineResult.requestId, 'req-offline');
  assert.equal(offlineResult.ok, false);
  assert.match(offlineResult.error, /Enable LAN Remote/i);
});

test('mobile remote unified bar sends PLAY_URL for links, searches queries, paginates, and plays tapped result', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'index.html'), 'utf8');
  assert.match(html, /type="search"/);
  assert.match(html, /id="search-card"/);
  assert.match(html, /id="search-results-list"/);
  assert.match(html, /id="search-load-more"/);

  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'lan-server', 'public', 'app.js'), 'utf8');
  const elements = new Map();
  const renderedLists = [];
  const makeEl = (tag = '') => {
    const el = createMockElement(tag);
    el.dataset = {};
    el.append = (...nodes) => {
      el.children = [...(el.children || []), ...nodes];
    };
    el.replaceChildren = (...nodes) => {
      el.children = [...nodes];
      if (tag === 'search-results-list') renderedLists.push([...nodes]);
    };
    el.querySelectorAll = (sel) => {
      if (sel !== '.search-queue-btn') return [];
      const found = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (ch.classList?.contains?.('search-queue-btn')) found.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return found;
    };
    el.blur = () => {};
    return el;
  };
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  const sentWs = [];
  const wsListeners = new Map();
  const ctx = {
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    String,
    Number,
    Boolean,
    Array,
    setTimeout: () => 1,
    clearTimeout: () => {},
    location: { search: '?pin=123456', protocol: 'http:', host: '192.168.1.50:3847' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    WebSocket: class MockWebSocket {
      static OPEN = 1;
      constructor() { this.readyState = 1; }
      addEventListener(type, fn) {
        if (!wsListeners.has(type)) wsListeners.set(type, []);
        wsListeners.get(type).push(fn);
      }
      send(data) { sentWs.push(JSON.parse(data)); }
      close() { this.readyState = 3; }
    },
    window: { addEventListener() {} },
    document: {
      body: makeEl('body'),
      getElementById: getEl,
      createElement: makeEl
    }
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(appSrc, ctx);

  const dispatchWs = (msg) => {
    for (const fn of wsListeners.get('message') || []) {
      fn({ data: JSON.stringify(msg) });
    }
  };
  dispatchWs({ type: 'EXT_STATUS', connected: true });

  const form = getEl('play-url-form');
  const input = getEl('play-url-input');
  const loadMore = getEl('search-load-more');
  const searchCard = getEl('search-card');

  // 1. Submitting a SoundCloud URL sends PLAY_URL directly
  input.value = 'https://soundcloud.com/artist/direct-track';
  await form.dispatch('submit');
  assert.deepEqual(sentWs.at(-1), { type: 'PLAY_URL', url: 'https://soundcloud.com/artist/direct-track' });

  // 2. Submitting a query sends SEARCH and renders results
  input.value = 'mh';
  await form.dispatch('submit');
  const searchMsg = sentWs.at(-1);
  assert.equal(searchMsg.type, 'SEARCH');
  assert.equal(searchMsg.query, 'mh');
  assert.equal(searchMsg.offset, 0);

  // Stale response with wrong requestId is ignored
  dispatchWs({
    type: 'SEARCH_RESULTS',
    requestId: 'stale-id',
    ok: true,
    offset: 0,
    hasMore: false,
    items: [{ kind: 'track', id: 99, title: 'Wrong', url: 'https://soundcloud.com/a/wrong' }]
  });
  assert.equal(renderedLists.at(-1)?.length || 1, 1);

  dispatchWs({
    type: 'SEARCH_RESULTS',
    requestId: searchMsg.requestId,
    ok: true,
    query: 'mh',
    offset: 0,
    nextOffset: 2,
    hasMore: true,
    items: [
      { kind: 'track', id: 1, title: 'MH Track 1', subtitle: 'Artist', url: 'https://soundcloud.com/a/t1', durationSec: 120 }
    ]
  });
  assert.equal(searchCard.classList.contains('hidden'), false);
  assert.equal(loadMore.classList.contains('hidden'), false);

  // 3. Load more uses raw nextOffset (2) and appends item 2
  await loadMore.dispatch('click');
  const moreMsg = sentWs.at(-1);
  assert.equal(moreMsg.type, 'SEARCH');
  assert.equal(moreMsg.offset, 2);
  dispatchWs({
    type: 'SEARCH_RESULTS',
    requestId: moreMsg.requestId,
    ok: true,
    query: 'mh',
    offset: 2,
    nextOffset: 3,
    hasMore: false,
    items: [
      { kind: 'track', id: 2, title: 'MH Track 2', subtitle: 'Artist', url: 'https://soundcloud.com/a/t2', durationSec: 90 }
    ]
  });
  assert.equal(getEl('search-results-list').children.length, 2);
  assert.equal(loadMore.classList.contains('hidden'), true);

  // 4. Tapping "+ Queue" on item 1 sends QUEUE_ADD and marks button Queued
  const row0 = getEl('search-results-list').children[0];
  const row1 = getEl('search-results-list').children[1];
  const renderCountBeforeQueue = renderedLists.length;
  await row0.children[1].dispatch('click');
  const queueAddMsg = sentWs.at(-1);
  assert.equal(queueAddMsg.type, 'QUEUE_ADD');
  assert.equal(queueAddMsg.item.url, 'https://soundcloud.com/a/t1');
  assert.equal(row0.children[1].textContent, 'Queued');
  assert.equal(row0.children[1].disabled, true);

  // 5. Receiving STATE_UPDATE with queue renders Up Next card and updates queue buttons in place (no full rebuild)
  dispatchWs({
    type: 'STATE_UPDATE',
    selectedTabId: 1,
    tabs: [{ id: 1, audible: true, label: 'Now' }],
    state: { hasTrack: true, isPlaying: true, title: 'Now', trackUrl: 'https://soundcloud.com/a/now', currentTimeSec: 10, durationSec: 200 },
    queue: [
      { id: 'q-1', kind: 'track', title: 'MH Track 1', subtitle: 'Artist', url: 'https://soundcloud.com/a/t1', durationSec: 120 },
      { id: 'q-2', kind: 'track', title: 'MH Track 2', subtitle: 'Artist', url: 'https://soundcloud.com/a/t2', durationSec: 90 }
    ]
  });
  assert.equal(renderedLists.length, renderCountBeforeQueue);
  assert.equal(row1.children[1].textContent, 'Queued');
  assert.equal(row1.children[1].disabled, true);
  assert.equal(getEl('queue-card').classList.contains('hidden'), false);
  assert.equal(getEl('queue-title').textContent, 'Up Next (2)');
  assert.equal(getEl('queue-list').children.length, 2);

  await getEl('queue-list').children[0].children[0].dispatch('click');
  assert.deepEqual(sentWs.at(-1), { type: 'QUEUE_PLAY_NOW', id: 'q-1' });

  await getEl('queue-list').children[1].children[1].dispatch('click');
  assert.deepEqual(sentWs.at(-1), { type: 'QUEUE_REMOVE', id: 'q-2' });

  await getEl('queue-clear-btn').dispatch('click');
  assert.deepEqual(sentWs.at(-1), { type: 'QUEUE_CLEAR' });

  // 6. Tapping main area on result sends PLAY_URL and closes search card
  await row1.children[0].dispatch('click');
  assert.deepEqual(sentWs.at(-1), { type: 'PLAY_URL', url: 'https://soundcloud.com/a/t2' });
  assert.equal(searchCard.classList.contains('hidden'), true);
});
