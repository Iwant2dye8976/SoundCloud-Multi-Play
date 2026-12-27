'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_PORT = 3847;
const MAX_WS_PAYLOAD = 1024 * 1024; // 1 MiB safety limit

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function isPrivateLanIpv4(addr) {
  if (!addr) return false;
  if (addr.startsWith('192.168.') || addr.startsWith('10.')) return true;
  if (addr.startsWith('172.')) {
    const second = Number(addr.split('.')[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function getLanIpAddress() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const info of addrs) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      const isVirtual = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Docker|Loopback/i.test(name);
      candidates.push({
        address: info.address,
        score: (isPrivateLanIpv4(info.address) ? 10 : 1) - (isVirtual ? 5 : 0)
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || '127.0.0.1';
}

function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function generatePin() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function getDefaultTrustedDevicesPath() {
  const baseDir = process.env.LOCALAPPDATA || path.join(os.homedir(), '.config');
  return path.join(baseDir, 'SoundCloudMultiPlay', 'trusted-devices.json');
}

function normalizeRemoteIp(remoteAddress = '') {
  return String(remoteAddress || '').replace(/^::ffff:/, '').trim();
}

function sanitizeDeviceText(value, maxLen = 48) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLen);
}

function formatDeviceLabel(userAgent = '', remoteAddress = '', model = '') {
  const ua = String(userAgent || '');
  let osName = 'Device';
  if (/iPhone/i.test(ua)) osName = 'iPhone';
  else if (/iPad/i.test(ua)) osName = 'iPad';
  else if (/Android/i.test(ua)) osName = 'Android';
  else if (/Windows/i.test(ua)) osName = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) osName = 'Mac';
  else if (/Linux/i.test(ua)) osName = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome|Chromium/i.test(ua)) browser = 'Safari';

  const cleanModel = sanitizeDeviceText(model, 48);
  const ip = normalizeRemoteIp(remoteAddress);
  if (cleanModel) {
    if (browser) return `${cleanModel} (${browser})`;
    if (osName !== 'Device') return `${cleanModel} (${osName})`;
    return cleanModel;
  }
  if (osName !== 'Device' && browser) return `${osName} (${browser})`;
  if (osName !== 'Device') return osName;
  if (ip) return `Device (${ip})`;
  return 'Remote device';
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function encodeWsFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, data]);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const secondByte = buffer[offset + 1];
    const fin = (firstByte & 0x80) !== 0;
    const opcode = firstByte & 0x0f;
    const masked = (secondByte & 0x80) !== 0;
    let payloadLen = secondByte & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(MAX_WS_PAYLOAD)) {
        throw new Error('WebSocket payload exceeds limit');
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    if (payloadLen > MAX_WS_PAYLOAD) {
      throw new Error('WebSocket payload exceeds limit');
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + payloadLen);
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }

    frames.push({ fin, opcode, payload });
    offset = cursor + maskLen + payloadLen;
  }

  return {
    frames,
    remaining: buffer.subarray(offset)
  };
}

function createWsClient(socket, onMessage, onClose) {
  let recvBuffer = Buffer.alloc(0);
  let textChunks = [];
  let closed = false;

  const client = {
    sendJson(obj) {
      if (closed || socket.destroyed) return;
      try {
        socket.write(encodeWsFrame(JSON.stringify(obj), 0x1));
      } catch {
        // Ignore write errors on closing sockets
      }
    },
    ping() {
      if (closed || socket.destroyed) return;
      try {
        socket.write(encodeWsFrame(Buffer.alloc(0), 0x9));
      } catch {
        // Ignore
      }
    },
    close(code = 1000) {
      if (closed) return;
      closed = true;
      try {
        const buf = Buffer.alloc(2);
        buf.writeUInt16BE(code, 0);
        socket.write(encodeWsFrame(buf, 0x8));
      } catch {
        // Ignore
      }
      socket.end();
      onClose();
    }
  };

  socket.on('data', (chunk) => {
    recvBuffer = Buffer.concat([recvBuffer, chunk]);
    let parsed;
    try {
      parsed = parseWsFrames(recvBuffer);
    } catch {
      client.close(1009);
      return;
    }
    recvBuffer = parsed.remaining;

    for (const frame of parsed.frames) {
      if (frame.opcode === 0x8) {
        client.close(1000);
        return;
      }
      if (frame.opcode === 0x9) {
        if (!closed && !socket.destroyed) {
          socket.write(encodeWsFrame(frame.payload, 0xa));
        }
        continue;
      }
      if (frame.opcode === 0xa) {
        continue;
      }
      if (frame.opcode === 0x1 || frame.opcode === 0x0) {
        textChunks.push(frame.payload);
        if (frame.fin) {
          const text = Buffer.concat(textChunks).toString('utf8');
          textChunks = [];
          try {
            const msg = JSON.parse(text);
            onMessage(msg);
          } catch {
            // Ignore malformed JSON messages
          }
        }
      }
    }
  });

  const finishClose = () => {
    if (!closed) {
      closed = true;
      socket.end();
      onClose();
    }
  };

  socket.on('end', finishClose);
  socket.on('close', finishClose);
  socket.on('error', finishClose);

  return client;
}

function rejectUpgrade(socket, statusCode, message) {
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
    );
  } catch {
    // Ignore
  }
  socket.destroy();
}

function acceptUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    rejectUpgrade(socket, 400, 'Bad Request');
    return false;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n'
    ].join('\r\n')
  );
  return true;
}

function derLen(len) {
  if (len < 128) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

function derInt(buf) {
  const padded = buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf;
  return derTag(0x02, padded);
}

function derOid(oid) {
  const parts = oid.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const enc = [v & 0x7f];
    while (v >= 128) {
      v >>= 7;
      enc.unshift((v & 0x7f) | 0x80);
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const str = String(date.getUTCFullYear()).slice(-2)
    + pad(date.getUTCMonth() + 1)
    + pad(date.getUTCDate())
    + pad(date.getUTCHours())
    + pad(date.getUTCMinutes())
    + pad(date.getUTCSeconds())
    + 'Z';
  return derTag(0x17, Buffer.from(str, 'ascii'));
}

function createSelfSignedCert(lanIp) {
  const safeIp = net.isIPv4(lanIp) ? lanIp : '127.0.0.1';
  const cachePath = path.join(os.tmpdir(), `sc-multiplay-tls-${safeIp}.json`);
  try {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (cached?.key && cached?.cert && Number(cached.expiresAt) - Date.now() > 30 * 86400 * 1000) {
      return { key: cached.key, cert: cached.cert };
    }
  } catch {
    // Generate fresh certificate
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const algId = derTag(0x30, [derOid('1.2.840.10045.4.3.2')]);
  const subject = derTag(0x30, [derTag(0x31, [derTag(0x30, [derOid('2.5.4.3'), derTag(0x0c, Buffer.from('SoundCloud Multi-Play'))])])]);
  const now = new Date();
  const expires = new Date(now.getTime() + 365 * 86400 * 1000);
  const validity = derTag(0x30, [derUtcTime(now), derUtcTime(expires)]);

  const sanEntries = [
    derTag(0x87, Buffer.from(safeIp.split('.').map(Number))),
    derTag(0x82, Buffer.from('localhost', 'ascii'))
  ];
  if (safeIp !== '127.0.0.1') {
    sanEntries.push(derTag(0x87, Buffer.from([127, 0, 0, 1])));
  }
  const san = derTag(0x30, sanEntries);
  const exts = derTag(0xa3, [derTag(0x30, [derTag(0x30, [derOid('2.5.29.17'), derTag(0x04, san)])])]);

  const tbs = derTag(0x30, [
    derTag(0xa0, [derInt(Buffer.from([2]))]),
    derInt(crypto.randomBytes(8)),
    algId,
    subject,
    validity,
    subject,
    spki,
    exts
  ]);
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = derTag(0x30, [tbs, algId, derTag(0x03, Buffer.concat([Buffer.from([0]), sig]))]);
  const cert = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' });

  try {
    fs.writeFileSync(cachePath, JSON.stringify({ key, cert, expiresAt: expires.getTime() }), { mode: 0o600 });
  } catch {
    // Non-fatal if temp cache cannot be written
  }
  return { key, cert };
}

function createLanServer(options = {}) {
  const host = options.host || '0.0.0.0';
  const envPort = process.env.PORT !== undefined && process.env.PORT !== ''
    ? Number(process.env.PORT)
    : DEFAULT_PORT;
  const port = options.port ?? (Number.isFinite(envPort) ? envPort : DEFAULT_PORT);
  const httpsPort = options.https === false ? null : (options.httpsPort ?? (port === 0 ? 0 : port + 1));
  const pin = String(options.pin || process.env.SC_LAN_PIN || generatePin());
  const publicDir = options.publicDir || PUBLIC_DIR;
  const lanIp = options.lanIp || getLanIpAddress();
  const trustedDevicesPath = options.trustedDevicesPath || getDefaultTrustedDevicesPath();

  let extClient = null;
  let lastStateUpdate = null;
  const mobileClients = new Set();
  const pendingSearchClients = new Map();

  function loadTrustedDevices() {
    try {
      const parsed = JSON.parse(fs.readFileSync(trustedDevicesPath, 'utf8'));
      if (parsed && typeof parsed.devices === 'object' && parsed.devices !== null) {
        return { ...parsed.devices };
      }
    } catch {
      // No saved devices yet
    }
    return {};
  }

  let trustedDevices = loadTrustedDevices();

  function saveTrustedDevices() {
    try {
      fs.mkdirSync(path.dirname(trustedDevicesPath), { recursive: true });
      fs.writeFileSync(
        trustedDevicesPath,
        JSON.stringify({ devices: trustedDevices }, null, 2),
        { mode: 0o600 }
      );
    } catch {
      // Ignore disk write errors
    }
  }

  function findDeviceByToken(token) {
    if (!token) return null;
    const candidateHash = hashToken(token);
    for (const [deviceId, entry] of Object.entries(trustedDevices)) {
      if (entry?.tokenHash && timingSafeEqualStr(candidateHash, entry.tokenHash)) {
        return deviceId;
      }
    }
    return null;
  }

  function notifyExtServerInfo() {
    if (extClient) {
      extClient.sendJson({ type: 'SERVER_INFO', ...getServerInfo() });
    }
  }

  function getServerInfo() {
    const addr = server.address();
    const activePort = typeof addr === 'object' && addr ? addr.port : port;
    const httpsAddr = httpsServer && httpsServer.listening ? httpsServer.address() : null;
    const activeHttpsPort = typeof httpsAddr === 'object' && httpsAddr ? httpsAddr.port : null;
    const useHttps = Boolean(activeHttpsPort);
    const onlineIds = new Set();
    for (const m of mobileClients) {
      if (m.deviceId) onlineIds.add(m.deviceId);
    }
    return {
      lanIp,
      port: activePort,
      httpsPort: activeHttpsPort,
      pin,
      url: useHttps ? `https://${lanIp}:${activeHttpsPort}/?pin=${pin}` : `http://${lanIp}:${activePort}/?pin=${pin}`,
      shortUrl: useHttps ? `https://${lanIp}:${activeHttpsPort}` : `http://${lanIp}:${activePort}`,
      httpUrl: `http://${lanIp}:${activePort}/?pin=${pin}`,
      extConnected: Boolean(extClient),
      mobileCount: mobileClients.size,
      trustedDeviceCount: Object.keys(trustedDevices).length,
      trustedDevices: Object.entries(trustedDevices)
        .map(([id, entry]) => ({
          id,
          name: entry?.name || 'Remote device',
          model: entry?.model || '',
          ip: entry?.ip || '',
          screen: entry?.screen || '',
          online: onlineIds.has(id),
          createdAt: Number(entry?.createdAt || 0),
          lastUsedAt: Number(entry?.lastUsedAt || 0)
        }))
        .sort((a, b) => Number(b.online) - Number(a.online) || b.lastUsedAt - a.lastUsedAt)
    };
  }

  function broadcastToMobile(msg) {
    for (const client of mobileClients) {
      client.sendJson(msg);
    }
  }

  function notifyExtMobileCount() {
    if (extClient) {
      extClient.sendJson({
        type: 'MOBILE_COUNT',
        mobileCount: mobileClients.size
      });
    }
  }

  function handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', 'http://localhost');

    if (reqUrl.pathname === '/api/info') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Localhost only' }));
        return;
      }
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      };
      const origin = String(req.headers.origin || '');
      if (origin.startsWith('chrome-extension://')) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers.Vary = 'Origin';
      }
      res.writeHead(200, headers);
      res.end(JSON.stringify(getServerInfo()));
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }

    const relPath = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '');
    const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const filePath = path.join(publicDir, safePath);

    if (!filePath.startsWith(publicDir)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    });
  }

  function handleUpgrade(req, socket) {
    const reqUrl = new URL(req.url || '/', 'http://localhost');

    if (reqUrl.pathname === '/ext') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
      if (!acceptUpgrade(req, socket)) return;

      if (extClient) {
        const old = extClient;
        extClient = null;
        old.close(1000);
      }

      const client = createWsClient(
        socket,
        (msg) => {
          if (msg?.type === 'STATE_UPDATE') {
            lastStateUpdate = msg;
            broadcastToMobile(msg);
          } else if (msg?.type === 'SEARCH_RESULTS' && msg.requestId) {
            const reqId = String(msg.requestId);
            const targetClient = pendingSearchClients.get(reqId);
            if (targetClient) {
              pendingSearchClients.delete(reqId);
              targetClient.sendJson(msg);
            }
          } else if (msg?.type === 'FORGET_DEVICE' && msg.deviceId) {
            const targetId = String(msg.deviceId);
            if (trustedDevices[targetId]) {
              delete trustedDevices[targetId];
              saveTrustedDevices();
            }
            for (const m of [...mobileClients]) {
              if (m.deviceId === targetId) {
                m.close(1008);
              }
            }
            notifyExtServerInfo();
          } else if (msg?.type === 'FORGET_ALL_DEVICES') {
            trustedDevices = {};
            saveTrustedDevices();
            for (const m of [...mobileClients]) {
              if (m.isTrustedDevice) {
                m.close(1008);
              }
            }
            notifyExtServerInfo();
          } else if (msg?.type === 'PING') {
            client.sendJson({ type: 'PONG' });
          }
        },
        () => {
          if (extClient === client) {
            extClient = null;
            pendingSearchClients.clear();
            broadcastToMobile({ type: 'EXT_STATUS', connected: false });
          }
        }
      );

      extClient = client;
      client.sendJson({ type: 'SERVER_INFO', ...getServerInfo() });
      broadcastToMobile({ type: 'EXT_STATUS', connected: true });
      if (mobileClients.size > 0) {
        client.sendJson({ type: 'GET_STATE' });
      }
      return;
    }

    if (reqUrl.pathname === '/mobile') {
      const cookies = parseCookies(req.headers.cookie);
      const providedPin = reqUrl.searchParams.get('pin') || '';
      const providedToken = reqUrl.searchParams.get('token') || cookies.scLanDeviceToken || '';
      const remember = reqUrl.searchParams.get('remember') === '1';

      const pinOk = Boolean(providedPin && timingSafeEqualStr(providedPin, pin));
      let matchedDeviceId = findDeviceByToken(providedToken);
      const authByToken = Boolean(matchedDeviceId);

      if (!pinOk && !authByToken) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }
      if (!acceptUpgrade(req, socket)) return;

      const reqUa = req.headers['user-agent'] || '';
      const reqIp = normalizeRemoteIp(req.socket.remoteAddress);
      let issuedToken = '';
      if (authByToken && trustedDevices[matchedDeviceId]) {
        trustedDevices[matchedDeviceId].lastUsedAt = Date.now();
        if (reqIp) trustedDevices[matchedDeviceId].ip = reqIp;
        if (!trustedDevices[matchedDeviceId].name) {
          trustedDevices[matchedDeviceId].name = formatDeviceLabel(reqUa, reqIp, trustedDevices[matchedDeviceId].model);
        }
        saveTrustedDevices();
        if (pinOk && providedToken) {
          issuedToken = providedToken;
        }
      } else if (pinOk && remember) {
        matchedDeviceId = crypto.randomBytes(12).toString('hex');
        issuedToken = crypto.randomBytes(32).toString('hex');
        trustedDevices[matchedDeviceId] = {
          name: formatDeviceLabel(reqUa, reqIp),
          model: '',
          ip: reqIp,
          screen: '',
          tokenHash: hashToken(issuedToken),
          createdAt: Date.now(),
          lastUsedAt: Date.now()
        };
        saveTrustedDevices();
      }

      const client = createWsClient(
        socket,
        (msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'PING') {
            client.sendJson({ type: 'PONG' });
            return;
          }
          if (msg.type === 'DEVICE_INFO') {
            if (matchedDeviceId && trustedDevices[matchedDeviceId]) {
              const entry = trustedDevices[matchedDeviceId];
              const nextModel = sanitizeDeviceText(msg.model, 48);
              const nextScreen = /^\d{2,5}x\d{2,5}$/.test(String(msg.screen || '')) ? String(msg.screen) : '';
              if (nextModel) {
                entry.model = nextModel;
                entry.name = formatDeviceLabel(reqUa, reqIp, nextModel);
              }
              if (nextScreen) {
                entry.screen = nextScreen;
              }
              saveTrustedDevices();
              notifyExtServerInfo();
            }
            return;
          }
          if (msg.type === 'UNPAIR') {
            if (matchedDeviceId && trustedDevices[matchedDeviceId]) {
              delete trustedDevices[matchedDeviceId];
              saveTrustedDevices();
              notifyExtServerInfo();
            }
            client.close(1000);
            return;
          }
          if (msg.type === 'SEARCH') {
            const reqId = String(msg.requestId || '').slice(0, 64);
            const query = typeof msg.query === 'string' ? msg.query.trim().slice(0, 160) : '';
            if (!reqId || !query) return;
            if (!extClient) {
              client.sendJson({
                type: 'SEARCH_RESULTS',
                requestId: reqId,
                query,
                offset: Math.max(0, Math.floor(Number(msg.offset) || 0)),
                ok: false,
                items: [],
                hasMore: false,
                totalResults: 0,
                error: 'Enable LAN Remote in Chrome popup'
              });
              return;
            }
            if (pendingSearchClients.size >= 100) {
              const oldestKey = pendingSearchClients.keys().next().value;
              pendingSearchClients.delete(oldestKey);
            }
            pendingSearchClients.set(reqId, client);
            extClient.sendJson({
              type: 'SEARCH',
              requestId: reqId,
              query,
              offset: Math.max(0, Math.floor(Number(msg.offset) || 0)),
              limit: Math.min(50, Math.max(1, Math.floor(Number(msg.limit) || 20)))
            });
            return;
          }
          if (
            msg.type === 'PLAYER_COMMAND' ||
            msg.type === 'SELECT_TAB' ||
            msg.type === 'PLAY_URL' ||
            msg.type === 'QUEUE_ADD' ||
            msg.type === 'QUEUE_REMOVE' ||
            msg.type === 'QUEUE_CLEAR' ||
            msg.type === 'QUEUE_PLAY_NOW' ||
            msg.type === 'RESUME_LAST_PLAYED' ||
            msg.type === 'CLEAR_LAST_PLAYED' ||
            msg.type === 'GET_STATE'
          ) {
            if (extClient) {
              extClient.sendJson(msg);
            } else {
              client.sendJson({ type: 'EXT_STATUS', connected: false });
            }
          }
        },
        () => {
          mobileClients.delete(client);
          for (const [reqId, owner] of pendingSearchClients) {
            if (owner === client) pendingSearchClients.delete(reqId);
          }
          notifyExtMobileCount();
          if (client.isTrustedDevice) notifyExtServerInfo();
        }
      );

      client.deviceId = matchedDeviceId || '';
      client.isTrustedDevice = Boolean(authByToken || issuedToken);
      mobileClients.add(client);
      notifyExtMobileCount();
      if (client.isTrustedDevice) notifyExtServerInfo();
      if (issuedToken) {
        client.sendJson({ type: 'DEVICE_TRUSTED', token: issuedToken, deviceId: matchedDeviceId });
      }
      client.sendJson({ type: 'EXT_STATUS', connected: Boolean(extClient) });
      if (lastStateUpdate) {
        client.sendJson(lastStateUpdate);
      }
      if (extClient) {
        extClient.sendJson({ type: 'GET_STATE' });
      }
      return;
    }

    rejectUpgrade(socket, 404, 'Not Found');
  }

  const server = http.createServer(handleRequest);
  server.on('upgrade', handleUpgrade);

  let httpsServer = null;
  if (httpsPort !== null) {
    try {
      const tlsCreds = createSelfSignedCert(lanIp);
      httpsServer = https.createServer(tlsCreds, handleRequest);
      httpsServer.on('upgrade', handleUpgrade);
    } catch {
      httpsServer = null;
    }
  }

  const pingTimer = setInterval(() => {
    if (extClient) extClient.ping();
    for (const m of mobileClients) m.ping();
  }, 20000);
  pingTimer.unref();

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(pingTimer);
    if (extClient) extClient.close(1001);
    for (const m of [...mobileClients]) m.close(1001);
    if (httpsServer && httpsServer.listening) {
      httpsServer.close(() => origClose(cb));
      return server;
    }
    return origClose(cb);
  };

  return {
    server,
    httpsServer,
    host,
    port,
    pin,
    lanIp,
    getServerInfo,
    start() {
      return new Promise((resolve) => {
        server.listen(port, host, () => {
          if (!httpsServer) {
            resolve(getServerInfo());
            return;
          }
          const onHttpsErr = () => {
            httpsServer.removeListener('error', onHttpsErr);
            httpsServer = null;
            resolve(getServerInfo());
          };
          httpsServer.once('error', onHttpsErr);
          httpsServer.listen(httpsPort, host, () => {
            httpsServer.removeListener('error', onHttpsErr);
            resolve(getServerInfo());
          });
        });
      });
    }
  };
}

function writeNativeMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  process.stdout.write(Buffer.concat([header, payload]));
}

function attachNativeStdin(onDisconnect) {
  let stdinBuf = Buffer.alloc(0);
  process.stdin.on('data', (chunk) => {
    stdinBuf = Buffer.concat([stdinBuf, chunk]);
    while (stdinBuf.length >= 4) {
      const msgLen = stdinBuf.readUInt32LE(0);
      if (msgLen > MAX_WS_PAYLOAD) {
        onDisconnect();
        return;
      }
      if (stdinBuf.length < 4 + msgLen) break;
      const raw = stdinBuf.subarray(4, 4 + msgLen).toString('utf8');
      stdinBuf = stdinBuf.subarray(4 + msgLen);
      try {
        const msg = JSON.parse(raw);
        if (msg?.type === 'SHUTDOWN') {
          onDisconnect();
          return;
        }
      } catch {
        // Ignore malformed native input
      }
    }
  });
  process.stdin.on('end', onDisconnect);
  process.stdin.on('close', onDisconnect);
  process.stdin.resume();
}

if (require.main === module) {
  const isNativeMode = process.argv.includes('--native');
  const instance = createLanServer();

  if (isNativeMode) {
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      instance.server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    };

    let addrRetries = 0;
    attachNativeStdin(shutdown);
    instance.server.on('error', (err) => {
      if (err?.code === 'EADDRINUSE') {
        if (addrRetries < 6) {
          addrRetries += 1;
          setTimeout(() => {
            if (!shuttingDown) {
              instance.start().then((info) => {
                writeNativeMessage({ type: 'NATIVE_READY', alreadyRunning: false, ...info });
              });
            }
          }, 250);
          return;
        }
        writeNativeMessage({ type: 'NATIVE_READY', alreadyRunning: true, port: instance.port });
        return;
      }
      writeNativeMessage({ type: 'NATIVE_ERROR', error: err?.message || 'Server error' });
      shutdown();
    });

    instance.start().then((info) => {
      writeNativeMessage({ type: 'NATIVE_READY', alreadyRunning: false, ...info });
    });
  } else {
    instance.start().then((info) => {
      console.log('');
      console.log('  SoundCloud Multi-Play LAN Remote Server');
      console.log('  ---------------------------------------');
      console.log(`  LAN URL : ${info.shortUrl}`);
      console.log(`  Pairing : ${info.url}`);
      console.log(`  PIN     : ${info.pin}`);
      console.log('');
      console.log('  Keep this terminal open while controlling from mobile.');
      console.log('');
    });
  }
}

module.exports = {
  createLanServer,
  getLanIpAddress,
  encodeWsFrame,
  parseWsFrames,
  writeNativeMessage
};
