'use strict';

const connPillEl = document.getElementById('conn-pill');
const connTextEl = document.getElementById('conn-text');
const btnDisconnect = document.getElementById('btn-disconnect');

const pinViewEl = document.getElementById('pin-view');
const pinFormEl = document.getElementById('pin-form');
const pinInputEl = document.getElementById('pin-input');
const pinErrorEl = document.getElementById('pin-error');
const rememberDeviceEl = document.getElementById('remember-device');
const btnScanQr = document.getElementById('btn-scan-qr');
const qrScannerEl = document.getElementById('qr-scanner');
const qrVideoEl = document.getElementById('qr-video');
const btnScanCancel = document.getElementById('btn-scan-cancel');

const remoteViewEl = document.getElementById('remote-view');
const playUrlFormEl = document.getElementById('play-url-form');
const playUrlInputEl = document.getElementById('play-url-input');
const playUrlErrorEl = document.getElementById('play-url-error');
const searchCardEl = document.getElementById('search-card');
const searchStatusEl = document.getElementById('search-status');
const searchCloseBtn = document.getElementById('search-close-btn');
const searchResultsListEl = document.getElementById('search-results-list');
const searchLoadMoreBtn = document.getElementById('search-load-more');
const queueCardEl = document.getElementById('queue-card');
const queueTitleEl = document.getElementById('queue-title');
const queueClearBtn = document.getElementById('queue-clear-btn');
const queueListEl = document.getElementById('queue-list');
const tabsBarEl = document.getElementById('tabs-bar');
const emptyStateEl = document.getElementById('empty-state');
const emptyMessageEl = document.getElementById('empty-message');
const resumeCardEl = document.getElementById('resume-card');
const resumeTitleEl = document.getElementById('resume-title');
const resumeTimeEl = document.getElementById('resume-time');
const resumeBtn = document.getElementById('resume-btn');
const clearResumeBtn = document.getElementById('clear-resume-btn');
const playerContentEl = document.getElementById('player-content');

const artworkEl = document.getElementById('artwork');
const artworkFallbackEl = document.getElementById('artwork-fallback');
const trackTitleEl = document.getElementById('track-title');
const trackArtistEl = document.getElementById('track-artist');

const progressRangeEl = document.getElementById('progress-range');
const timePassedEl = document.getElementById('time-passed');
const timeDurationEl = document.getElementById('time-duration');

const btnShuffle = document.getElementById('btn-shuffle');
const btnPrev = document.getElementById('btn-prev');
const btnBack10 = document.getElementById('btn-back10');
const btnPlay = document.getElementById('btn-play');
const iconPlay = document.getElementById('icon-play');
const iconPause = document.getElementById('icon-pause');
const btnFwd10 = document.getElementById('btn-fwd10');
const btnNext = document.getElementById('btn-next');
const btnRepeat = document.getElementById('btn-repeat');
const repeatBadgeEl = document.getElementById('repeat-badge');

const btnMute = document.getElementById('btn-mute');
const iconVol = document.getElementById('icon-vol');
const iconMuted = document.getElementById('icon-muted');
const volumeRangeEl = document.getElementById('volume-range');
const volumeValueEl = document.getElementById('volume-value');

const btnLike = document.getElementById('btn-like');
const likeTextEl = document.getElementById('like-text');
const iconHeartOutline = btnLike.querySelector('.icon-heart-outline');
const iconHeartSolid = btnLike.querySelector('.icon-heart-solid');

const btnFollow = document.getElementById('btn-follow');
const followTextEl = document.getElementById('follow-text');
const iconFollowAdd = btnFollow.querySelector('.icon-follow-add');
const iconFollowCheck = btnFollow.querySelector('.icon-follow-check');

const btnCopy = document.getElementById('btn-copy');
const copyTextEl = document.getElementById('copy-text');
const iconCopyLink = btnCopy.querySelector('.icon-copy-link');
const iconCopyDone = btnCopy.querySelector('.icon-copy-done');

let ws = null;
let activePin = '';
let activeToken = '';
let reconnectTimer = null;
let manualDisconnect = false;
let extConnected = false;
let latestState = null;
let lastTabsKey = '';
let lastRenderedTrackUrl = '';
let copyResetTimer = null;
let isDraggingSeek = false;
let activeSeekPointerId = null;
let pendingDragRatio = null;
let pendingSeekTarget = null;
let seekLockUntil = 0;
let isDraggingVolume = false;
let volumeSendTimer = null;
let qrStream = null;
let qrScanTimer = null;
let searchSeq = 0;
let activeSearchId = '';
let activeSearchQuery = '';
let activeSearchOffset = 0;
let isSearching = false;
let searchItems = [];
let searchTimeoutTimer = null;
let currentQueue = [];
let lastQueueKey = '';

function setConnectionStatus(kind, text) {
  connPillEl.className = `conn-pill ${kind || ''}`.trim();
  connTextEl.textContent = text;
}

function formatTime(totalSec) {
  const sec = Math.max(0, Math.floor(totalSec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

function setProgressVisual(pct, timeText) {
  const clamped = Math.min(100, Math.max(0, pct));
  progressRangeEl.style.setProperty('--progress', `${clamped}%`);
  progressRangeEl.setAttribute('aria-valuenow', String(Math.round(clamped)));
  if (timeText !== undefined) {
    progressRangeEl.setAttribute('aria-valuetext', timeText);
  }
}

function setVolumeVisual(pct) {
  const clamped = Math.round(Math.min(100, Math.max(0, pct)));
  volumeRangeEl.style.setProperty('--vol', `${clamped}%`);
  volumeValueEl.textContent = `${clamped}%`;
}

function showPinView(errorMsg = '') {
  pinViewEl.classList.remove('hidden');
  remoteViewEl.classList.add('hidden');
  btnDisconnect.classList.add('hidden');
  if (errorMsg) {
    pinErrorEl.textContent = errorMsg;
    pinErrorEl.classList.remove('hidden');
  } else {
    pinErrorEl.classList.add('hidden');
  }
}

function showRemoteView() {
  stopQrScanner();
  pinViewEl.classList.add('hidden');
  remoteViewEl.classList.remove('hidden');
  btnDisconnect.classList.remove('hidden');
  pinErrorEl.classList.add('hidden');
}

function sendWs(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function parseSoundCloudUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (/^https?:$/i.test(parsed.protocol) && /(^|\.)soundcloud\.com$/i.test(parsed.hostname)) {
      return parsed;
    }
  } catch {
    // Not a URL
  }
  return null;
}

function normalizeTrackUrl(url) {
  const parsed = parseSoundCloudUrl(url);
  if (!parsed) return '';
  const host = parsed.hostname.replace(/^(www|m)\./i, '').toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
  return `${parsed.protocol}//${host}${path}`;
}

function isUrlInQueue(url) {
  const norm = normalizeTrackUrl(url);
  if (!norm) return false;
  return currentQueue.some((q) => normalizeTrackUrl(q.url) === norm);
}

function getSearchArtworkUrl(url) {
  if (!url) return '';
  return String(url).replace(
    /-(large|t50x50|t120x120|t200x200|t300x300|t500x500)(\.[a-z0-9]+)(\?.*)?$/i,
    '-t200x200$2$3'
  );
}

function hideSearchResults() {
  clearTimeout(searchTimeoutTimer);
  searchTimeoutTimer = null;
  activeSearchId = '';
  isSearching = false;
  searchItems = [];
  activeSearchQuery = '';
  activeSearchOffset = 0;
  searchCardEl?.classList.add('hidden');
  searchLoadMoreBtn?.classList.add('hidden');
  if (searchLoadMoreBtn) searchLoadMoreBtn.disabled = false;
  searchResultsListEl?.replaceChildren();
}

function setSearchMessage(text) {
  const empty = document.createElement('div');
  empty.className = 'search-empty';
  empty.textContent = text;
  searchResultsListEl?.replaceChildren(empty);
}

function buildTrackRow(item, actionEl, onMainClick, showKindBadge = false) {
  const row = document.createElement('div');
  row.className = 'search-item';

  const mainBtn = document.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'search-item-main';

  const artWrap = document.createElement('div');
  artWrap.className = 'search-item-art-wrap';
  if (item.kind === 'user') artWrap.classList.add('is-user');

  const artUrl = getSearchArtworkUrl(item.artworkUrl);
  if (artUrl && /^https?:\/\//i.test(artUrl)) {
    const img = document.createElement('img');
    img.className = 'search-item-art';
    img.src = artUrl;
    img.alt = '';
    img.loading = 'lazy';
    artWrap.appendChild(img);
  } else {
    const fallback = document.createElement('span');
    fallback.className = 'search-item-art-fallback';
    fallback.textContent = item.kind === 'user' ? '●' : '♪';
    artWrap.appendChild(fallback);
  }

  const meta = document.createElement('div');
  meta.className = 'search-item-meta';

  const title = document.createElement('div');
  title.className = 'search-item-title';
  title.textContent = item.title || 'Untitled';

  const sub = document.createElement('div');
  sub.className = 'search-item-sub';

  if (showKindBadge && (item.kind === 'playlist' || item.kind === 'user')) {
    const badge = document.createElement('span');
    badge.className = 'search-kind-badge';
    badge.textContent = item.kind === 'user' ? 'Artist' : (item.isAlbum ? 'Album' : 'Playlist');
    sub.appendChild(badge);
  }

  const subText = document.createElement('span');
  subText.className = 'search-item-sub-text';
  subText.textContent = showKindBadge && item.kind === 'playlist' && item.trackCount > 0
    ? `${item.subtitle || 'SoundCloud'} · ${item.trackCount} tracks`
    : (item.subtitle || 'SoundCloud');
  sub.appendChild(subText);
  meta.append(title, sub);

  mainBtn.append(artWrap, meta);

  if (item.kind === 'track' && item.durationSec > 0) {
    const dur = document.createElement('span');
    dur.className = 'search-item-dur';
    dur.textContent = formatTime(item.durationSec);
    mainBtn.appendChild(dur);
  }

  mainBtn.addEventListener('click', onMainClick);
  row.append(mainBtn, actionEl);
  return row;
}

function setQueueBtnState(btn, queued) {
  btn.textContent = queued ? 'Queued' : '+ Queue';
  btn.disabled = queued;
  btn.classList.toggle('queued', queued);
  btn.setAttribute('aria-label', queued ? 'Added to queue' : 'Add to queue');
}

function createSearchItemElement(item) {
  const queueBtn = document.createElement('button');
  queueBtn.type = 'button';
  queueBtn.className = 'search-queue-btn';
  const normUrl = normalizeTrackUrl(item.url);
  if (queueBtn.dataset) queueBtn.dataset.url = normUrl;
  setQueueBtnState(queueBtn, isUrlInQueue(item.url));
  queueBtn.addEventListener('click', (e) => {
    e?.stopPropagation?.();
    const parsed = parseSoundCloudUrl(item.url);
    if (!parsed || isUrlInQueue(parsed.href)) return;
    sendWs({
      type: 'QUEUE_ADD',
      item: {
        kind: item.kind || 'track',
        title: item.title || 'Untitled',
        subtitle: item.subtitle || 'SoundCloud',
        url: parsed.href,
        artworkUrl: item.artworkUrl || '',
        durationSec: Number(item.durationSec) || 0,
        trackCount: Number(item.trackCount) || 0,
        isAlbum: Boolean(item.isAlbum)
      }
    });
    setQueueBtnState(queueBtn, true);
  });

  return buildTrackRow(
    item,
    queueBtn,
    () => {
      const parsed = parseSoundCloudUrl(item.url);
      if (!parsed) return;
      playUrlErrorEl?.classList.add('hidden');
      sendWs({ type: 'PLAY_URL', url: parsed.href });
      hideSearchResults();
      playUrlInputEl?.blur?.();
    },
    true
  );
}

function createQueueItemElement(item) {
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'queue-remove-btn';
  removeBtn.textContent = '×';
  removeBtn.setAttribute('aria-label', 'Remove from queue');
  removeBtn.addEventListener('click', (e) => {
    e?.stopPropagation?.();
    sendWs({ type: 'QUEUE_REMOVE', id: item.id });
  });

  return buildTrackRow(
    item,
    removeBtn,
    () => sendWs({ type: 'QUEUE_PLAY_NOW', id: item.id }),
    false
  );
}

function renderQueue(queue) {
  const list = Array.isArray(queue) ? queue : [];
  currentQueue = list;
  const key = list.map((q) => q.id || q.url).join('|');
  if (key === lastQueueKey) return;
  lastQueueKey = key;

  if (list.length === 0) {
    queueCardEl?.classList.add('hidden');
    queueListEl?.replaceChildren();
  } else {
    queueCardEl?.classList.remove('hidden');
    if (queueTitleEl) queueTitleEl.textContent = `Up Next (${list.length})`;
    queueListEl?.replaceChildren(...list.map(createQueueItemElement));
  }

  const queueBtns = searchResultsListEl?.querySelectorAll?.('.search-queue-btn');
  if (queueBtns) {
    for (const btn of queueBtns) {
      setQueueBtnState(btn, isUrlInQueue(btn.dataset?.url || ''));
    }
  }
}

function renderSearchResults(msg) {
  if (!msg || String(msg.requestId || '') !== activeSearchId) return;
  clearTimeout(searchTimeoutTimer);
  searchTimeoutTimer = null;
  isSearching = false;
  if (searchLoadMoreBtn) {
    searchLoadMoreBtn.disabled = false;
    searchLoadMoreBtn.textContent = 'Load more';
  }
  searchCardEl?.classList.remove('hidden');

  if (!msg.ok) {
    searchStatusEl.textContent = `Search: "${activeSearchQuery}"`;
    searchLoadMoreBtn?.classList.add('hidden');
    if (searchItems.length === 0) {
      setSearchMessage(msg.error || 'Search failed.');
    } else {
      searchStatusEl.textContent = msg.error || 'Could not load more results.';
    }
    return;
  }

  const incoming = Array.isArray(msg.items) ? msg.items.filter((it) => parseSoundCloudUrl(it?.url)) : [];
  const offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
  if (offset === 0) {
    searchItems = incoming;
  } else {
    searchItems = [...searchItems, ...incoming];
  }
  const nextOffset = Number(msg.nextOffset);
  activeSearchOffset = Number.isFinite(nextOffset) && nextOffset >= 0
    ? nextOffset
    : offset + incoming.length;

  searchStatusEl.textContent = searchItems.length > 0
    ? `Results for "${activeSearchQuery}" (${searchItems.length})`
    : `No results for "${activeSearchQuery}"`;

  if (searchItems.length === 0) {
    setSearchMessage('No tracks, playlists, or artists found.');
  } else {
    searchResultsListEl?.replaceChildren(...searchItems.map(createSearchItemElement));
  }

  searchLoadMoreBtn?.classList.toggle('hidden', !msg.hasMore);
}

function runSearch(query, offset = 0) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return;
  if (!extConnected || !ws || ws.readyState !== 1) {
    searchCardEl?.classList.remove('hidden');
    searchStatusEl.textContent = `Search: "${cleanQuery}"`;
    searchLoadMoreBtn?.classList.add('hidden');
    setSearchMessage('Waiting for Chrome extension connection...');
    return;
  }

  clearTimeout(searchTimeoutTimer);
  const reqId = `s-${++searchSeq}-${Date.now()}`;
  activeSearchId = reqId;
  activeSearchQuery = cleanQuery;
  isSearching = true;
  if (offset === 0) {
    searchItems = [];
    activeSearchOffset = 0;
    searchCardEl?.classList.remove('hidden');
    searchStatusEl.textContent = `Searching "${cleanQuery}"...`;
    searchLoadMoreBtn?.classList.add('hidden');
    setSearchMessage('Searching SoundCloud...');
  } else if (searchLoadMoreBtn) {
    searchLoadMoreBtn.disabled = true;
    searchLoadMoreBtn.textContent = 'Loading...';
  }

  sendWs({
    type: 'SEARCH',
    requestId: reqId,
    query: cleanQuery,
    offset,
    limit: 20
  });

  searchTimeoutTimer = setTimeout(() => {
    if (activeSearchId !== reqId || !isSearching) return;
    isSearching = false;
    if (searchLoadMoreBtn) {
      searchLoadMoreBtn.disabled = false;
      searchLoadMoreBtn.textContent = 'Load more';
    }
    if (searchItems.length === 0) {
      searchStatusEl.textContent = `Search: "${activeSearchQuery}"`;
      setSearchMessage('Search timed out. Try again.');
    } else {
      searchStatusEl.textContent = 'Could not load more results.';
    }
  }, 12000);
}

function sendCommand(command, value) {
  sendWs({ type: 'PLAYER_COMMAND', command, value });
}

function renderTabs(tabs, selectedTabId) {
  if (!Array.isArray(tabs) || tabs.length < 2) {
    if (lastTabsKey !== '') {
      lastTabsKey = '';
      tabsBarEl.classList.add('hidden');
      tabsBarEl.replaceChildren();
    }
    return;
  }

  const key = `${selectedTabId}|${tabs.map((t) => `${t.id}:${t.audible ? 1 : 0}:${t.label}`).join('\u0001')}`;
  if (key === lastTabsKey) return;
  lastTabsKey = key;

  tabsBarEl.classList.remove('hidden');
  const chips = tabs.map((tab) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tab-chip';
    if (tab.id === selectedTabId) btn.classList.add('active');
    if (tab.audible) btn.classList.add('audible');
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(tab.id === selectedTabId));

    const dot = document.createElement('span');
    dot.className = 'tab-chip-dot';
    const label = document.createElement('span');
    label.className = 'tab-chip-text';
    label.textContent = tab.label || `Tab ${tab.id}`;

    btn.append(dot, label);
    btn.addEventListener('click', () => {
      sendWs({ type: 'SELECT_TAB', tabId: tab.id });
    });
    return btn;
  });
  tabsBarEl.replaceChildren(...chips);
}

function getHighResArtworkUrl(url) {
  if (!url) return '';
  return String(url).replace(
    /-(large|t50x50|t120x120|t200x200|t300x300)(\.[a-z0-9]+)(\?.*)?$/i,
    '-t500x500$2$3'
  );
}

function cleanTrackUrl(url) {
  return url ? String(url).split('?')[0] : '';
}

function resetCopyButton() {
  clearTimeout(copyResetTimer);
  copyResetTimer = null;
  btnCopy.classList.remove('copied');
  iconCopyLink.classList.remove('hidden');
  iconCopyDone.classList.add('hidden');
  copyTextEl.textContent = 'Copy link';
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to execCommand on non-HTTPS LAN origins
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    if (!document.execCommand?.('copy')) {
      throw new Error('execCommand copy failed');
    }
  } finally {
    textarea.remove();
  }
}

async function copySongLink() {
  const url = cleanTrackUrl(latestState?.trackUrl);
  if (!url) return;
  try {
    await copyTextToClipboard(url);
    resetCopyButton();
    btnCopy.classList.add('copied');
    iconCopyLink.classList.add('hidden');
    iconCopyDone.classList.remove('hidden');
    copyTextEl.textContent = 'Copied!';
    copyResetTimer = setTimeout(resetCopyButton, 1800);
  } catch {
    resetCopyButton();
    copyTextEl.textContent = 'Copy failed';
    copyResetTimer = setTimeout(resetCopyButton, 1800);
  }
}

function renderState(state, lastPlayed = null) {
  latestState = state;
  if (!state || !state.hasTrack) {
    if (lastRenderedTrackUrl) {
      lastRenderedTrackUrl = '';
      resetCopyButton();
    }
    btnCopy.disabled = true;
    emptyStateEl.classList.remove('hidden');
    playerContentEl.classList.add('hidden');
    emptyMessageEl.textContent = extConnected
      ? 'Start playing a track on SoundCloud to control it here.'
      : 'Waiting for Chrome extension connection...';
    if (resumeCardEl) {
      if (lastPlayed && lastPlayed.trackUrl && lastPlayed.timeSec >= 5) {
        resumeCardEl.classList.remove('hidden');
        resumeTitleEl.textContent = lastPlayed.title || 'Last played track';
        resumeTimeEl.textContent = `${formatTime(lastPlayed.timeSec)} / ${formatTime(lastPlayed.durationSec)}`;
      } else {
        resumeCardEl.classList.add('hidden');
      }
    }
    return;
  }

  emptyStateEl.classList.add('hidden');
  playerContentEl.classList.remove('hidden');

  trackTitleEl.textContent = state.title || 'Unknown Track';
  trackArtistEl.textContent = state.artist || 'SoundCloud';

  const hiResArt = getHighResArtworkUrl(state.artworkUrl);
  if (hiResArt) {
    if (artworkEl.src !== hiResArt) artworkEl.src = hiResArt;
    artworkEl.classList.remove('hidden');
    artworkFallbackEl.classList.add('hidden');
  } else {
    artworkEl.classList.add('hidden');
    artworkFallbackEl.classList.remove('hidden');
  }

  iconPlay.classList.toggle('hidden', Boolean(state.isPlaying));
  iconPause.classList.toggle('hidden', !state.isPlaying);

  btnShuffle.classList.toggle('active', Boolean(state.shuffle));
  btnRepeat.classList.toggle('active', state.repeat && state.repeat !== 'none');
  repeatBadgeEl.classList.toggle('hidden', state.repeat !== 'one');

  iconVol.classList.toggle('hidden', Boolean(state.muted));
  iconMuted.classList.toggle('hidden', !state.muted);
  btnMute.classList.toggle('active', Boolean(state.muted));

  if (!isDraggingVolume) {
    const volPct = state.muted ? 0 : Math.round((state.volume ?? 1) * 100);
    volumeRangeEl.value = String(volPct);
    setVolumeVisual(volPct);
  }

  const liked = Boolean(state.liked);
  btnLike.classList.toggle('active', liked);
  btnLike.disabled = !state.canLike;
  likeTextEl.textContent = liked ? 'Liked' : 'Like';
  iconHeartOutline.classList.toggle('hidden', liked);
  iconHeartSolid.classList.toggle('hidden', !liked);

  const following = Boolean(state.following);
  btnFollow.classList.toggle('active', following);
  btnFollow.disabled = !state.canFollow;
  followTextEl.textContent = following ? 'Following' : 'Follow';
  iconFollowAdd.classList.toggle('hidden', following);
  iconFollowCheck.classList.toggle('hidden', !following);

  const nextTrackUrl = cleanTrackUrl(state.trackUrl);
  if (nextTrackUrl !== lastRenderedTrackUrl) {
    lastRenderedTrackUrl = nextTrackUrl;
    seekLockUntil = 0;
    pendingSeekTarget = null;
    resetCopyButton();
  }
  btnCopy.disabled = !nextTrackUrl;

  const now = Date.now();
  if (!isDraggingSeek && seekLockUntil > now && pendingSeekTarget !== null) {
    if (Math.abs((state.currentTimeSec || 0) - pendingSeekTarget) <= 2) {
      seekLockUntil = 0;
      pendingSeekTarget = null;
    }
  } else if (now > seekLockUntil) {
    pendingSeekTarget = null;
  }

  if (!isDraggingSeek && now > seekLockUntil) {
    const ratio = state.durationSec > 0 ? state.currentTimeSec / state.durationSec : 0;
    const pct = Math.min(100, Math.max(0, ratio * 100));
    const displayTime = state.currentTimeText || formatTime(state.currentTimeSec);
    setProgressVisual(pct, displayTime);
    timePassedEl.textContent = displayTime;
  }
  timeDurationEl.textContent = state.durationText || formatTime(state.durationSec);
}

function getSavedDeviceToken() {
  try {
    const lsToken = localStorage.getItem('scLanDeviceToken');
    if (lsToken) return lsToken;
  } catch {
    // Ignore localStorage errors
  }
  try {
    const match = String(document.cookie || '').match(/(?:^|;\s*)scLanDeviceToken=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  } catch {
    // Ignore cookie errors
  }
  return '';
}

function saveDeviceToken(token) {
  if (!token) return;
  try {
    localStorage.setItem('scLanDeviceToken', token);
  } catch {
    // Ignore localStorage errors
  }
  try {
    document.cookie = `scLanDeviceToken=${encodeURIComponent(token)}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // Ignore cookie errors
  }
}

function clearSavedDeviceToken() {
  try {
    localStorage.removeItem('scLanDeviceToken');
  } catch {
    // Ignore localStorage errors
  }
  try {
    document.cookie = 'scLanDeviceToken=; path=/; max-age=0; SameSite=Lax';
  } catch {
    // Ignore cookie errors
  }
}

async function sendDeviceInfo() {
  let model = '';
  try {
    if (typeof navigator?.userAgentData?.getHighEntropyValues === 'function') {
      const vals = await Promise.race([
        navigator.userAgentData.getHighEntropyValues(['model']),
        new Promise((r) => setTimeout(() => r(null), 150))
      ]);
      if (vals?.model && vals.model !== 'K') {
        model = String(vals.model).trim();
      }
    }
  } catch {
    // Ignore UA-CH unavailability
  }
  const screenSize =
    typeof screen !== 'undefined' && screen.width && screen.height
      ? `${screen.width}x${screen.height}`
      : '';
  if (model || screenSize) {
    sendWs({ type: 'DEVICE_INFO', model, screen: screenSize });
  }
}

function connectWebSocket(auth) {
  const pin = typeof auth === 'string' ? auth : (auth?.pin || '');
  const token = typeof auth === 'object' && auth ? (auth.token || '') : '';
  if (!pin && !token) return;

  clearTimeout(reconnectTimer);
  if (ws) {
    try { ws.close(); } catch { /* ignore */ }
    ws = null;
  }

  activePin = pin;
  activeToken = token;
  manualDisconnect = false;
  let openedOnce = false;

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams();
  if (token && !pin) {
    params.set('token', token);
  } else {
    params.set('pin', pin);
    if (token) {
      params.set('token', token);
    }
    if (rememberDeviceEl?.checked) {
      params.set('remember', '1');
    }
  }
  const url = `${proto}//${location.host}/mobile?${params.toString()}`;
  setConnectionStatus('waiting', 'Connecting...');

  const socket = new WebSocket(url);
  ws = socket;

  socket.addEventListener('open', () => {
    openedOnce = true;
    if (pin) {
      try { sessionStorage.setItem('scLanPin', pin); } catch { /* ignore */ }
    }
    showRemoteView();
    setConnectionStatus('waiting', 'Waiting for extension...');
    sendWs({ type: 'GET_STATE' });
    sendDeviceInfo();
  });

  socket.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'DEVICE_TRUSTED' && msg.token) {
      activeToken = msg.token;
      activePin = '';
      saveDeviceToken(msg.token);
      try {
        sessionStorage.removeItem('scLanPin');
      } catch {
        // Ignore storage errors
      }
      sendDeviceInfo();
      return;
    }

    if (msg.type === 'EXT_STATUS') {
      extConnected = Boolean(msg.connected);
      if (extConnected) {
        setConnectionStatus('connected', 'Connected to PC');
      } else {
        setConnectionStatus('waiting', 'Enable LAN Remote in Chrome popup');
        if (isSearching) {
          clearTimeout(searchTimeoutTimer);
          isSearching = false;
          if (searchItems.length === 0) setSearchMessage('Chrome extension disconnected.');
        }
        renderState(null);
      }
      return;
    }

    if (msg.type === 'SEARCH_RESULTS') {
      renderSearchResults(msg);
      return;
    }

    if (msg.type === 'STATE_UPDATE') {
      extConnected = true;
      setConnectionStatus('connected', 'Connected to PC');
      renderTabs(msg.tabs || [], msg.selectedTabId);
      renderState(msg.state || null, msg.lastPlayed || null);
      if (Array.isArray(msg.queue)) {
        renderQueue(msg.queue);
      }
    }
  });

  socket.addEventListener('close', async (event) => {
    if (ws !== socket) return;
    ws = null;
    if (manualDisconnect) return;

    if (!openedOnce || event.code === 1008) {
      // If a token-authenticated reconnect failed before opening (e.g. server restarting),
      // probe `/` first so a transient network drop doesn't wipe a valid device token.
      if (!openedOnce && event.code !== 1008 && activeToken && typeof fetch === 'function') {
        try {
          const probe = await fetch('/', { method: 'HEAD', cache: 'no-store' });
          if (!probe.ok) throw new Error('probe failed');
        } catch {
          setConnectionStatus('waiting', 'Server unreachable, retrying...');
          reconnectTimer = setTimeout(() => {
            if (!manualDisconnect && activeToken) {
              connectWebSocket({ token: activeToken });
            }
          }, 2000);
          return;
        }
      }

      try {
        sessionStorage.removeItem('scLanPin');
      } catch {
        // Ignore storage errors
      }
      clearSavedDeviceToken();
      activePin = '';
      activeToken = '';
      setConnectionStatus('error', 'Authentication failed');
      showPinView(event.code === 1008
        ? 'Device was unpaired on PC. Enter PIN or scan QR to reconnect.'
        : 'Invalid PIN or session expired.');
      return;
    }

    setConnectionStatus('waiting', 'Reconnecting...');
    reconnectTimer = setTimeout(() => {
      if (!manualDisconnect && (activeToken || activePin)) {
        connectWebSocket(activeToken ? { token: activeToken } : { pin: activePin });
      }
    }, 2000);
  });
}

pinFormEl.addEventListener('submit', (e) => {
  e.preventDefault();
  const pin = pinInputEl.value.trim();
  if (!/^\d{4,12}$/.test(pin)) {
    pinErrorEl.textContent = 'Enter a valid numeric PIN.';
    pinErrorEl.classList.remove('hidden');
    return;
  }
  connectWebSocket(pin);
});

function extractPinFromQrValue(rawValue) {
  const text = String(rawValue || '').trim();
  if (/^\d{4,12}$/.test(text)) return text;
  try {
    const parsed = new URL(text);
    const pin = parsed.searchParams.get('pin') || '';
    if (/^\d{4,12}$/.test(pin)) return pin;
  } catch {
    // Not a URL
  }
  return '';
}

function stopQrScanner() {
  clearTimeout(qrScanTimer);
  qrScanTimer = null;
  if (qrStream) {
    for (const track of qrStream.getTracks()) track.stop();
    qrStream = null;
  }
  if (qrVideoEl) qrVideoEl.srcObject = null;
  qrScannerEl?.classList.add('hidden');
}

function decodeQrFromVideoFrame(canvas, ctx) {
  if (!globalThis.scQrDecode?.decodeQrFromImageData) return '';
  const vw = qrVideoEl.videoWidth || 0;
  const vh = qrVideoEl.videoHeight || 0;
  if (!vw || !vh) return '';
  const maxDim = 720;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const w = Math.max(21, Math.round(vw * scale));
  const h = Math.max(21, Math.round(vh * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.drawImage(qrVideoEl, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const decoded = globalThis.scQrDecode.decodeQrFromImageData(imgData.data, w, h);
  return extractPinFromQrValue(decoded);
}

async function startLiveQrScanner() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('CAMERA_UNAVAILABLE');
  }
  stopQrScanner();
  const detector = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
  const canvas = detector ? null : document.createElement('canvas');
  const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;
  if (!detector && (!ctx || !globalThis.scQrDecode?.decodeQrFromImageData)) {
    throw new Error('DECODER_UNAVAILABLE');
  }

  qrStream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' } },
    audio: false
  });
  qrVideoEl.srcObject = qrStream;
  await qrVideoEl.play();
  qrScannerEl.classList.remove('hidden');
  pinErrorEl.classList.add('hidden');

  const scanFrame = async () => {
    if (!qrStream) return;
    try {
      let pin = '';
      if (detector) {
        const codes = await detector.detect(qrVideoEl);
        for (const code of codes) {
          pin = extractPinFromQrValue(code.rawValue);
          if (pin) break;
        }
      } else {
        pin = decodeQrFromVideoFrame(canvas, ctx);
      }
      if (pin) {
        stopQrScanner();
        pinInputEl.value = pin;
        connectWebSocket(pin);
        return;
      }
    } catch {
      // Ignore single-frame detection errors
    }
    qrScanTimer = setTimeout(scanFrame, 250);
  };
  scanFrame();
}

btnScanQr?.addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    if (location.protocol === 'http:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      const httpsPort = Number(location.port || 3847) + 1;
      pinErrorEl.textContent = `Live camera requires HTTPS. Open https://${location.hostname}:${httpsPort} or enter the 6-digit PIN above.`;
    } else {
      pinErrorEl.textContent = 'Live camera requires HTTPS or localhost. Enter the 6-digit PIN above.';
    }
    pinErrorEl.classList.remove('hidden');
    return;
  }
  try {
    await startLiveQrScanner();
  } catch (err) {
    stopQrScanner();
    if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
      pinErrorEl.textContent = 'Camera permission denied. Allow camera access or enter the 6-digit PIN above.';
    } else {
      pinErrorEl.textContent = 'Could not start live camera scanner. Enter the 6-digit PIN above.';
    }
    pinErrorEl.classList.remove('hidden');
  }
});

btnScanCancel?.addEventListener('click', stopQrScanner);

btnDisconnect.addEventListener('click', () => {
  manualDisconnect = true;
  clearTimeout(reconnectTimer);
  try {
    sessionStorage.removeItem('scLanPin');
  } catch {
    // Ignore storage errors
  }
  clearSavedDeviceToken();
  activePin = '';
  activeToken = '';
  hideSearchResults();
  if (ws) {
    if (ws.readyState === 1) {
      sendWs({ type: 'UNPAIR' });
    }
    try { ws.close(); } catch { /* ignore */ }
    ws = null;
  }
  setConnectionStatus('', 'Enter PIN to connect');
  showPinView();
});

function triggerStepSeek(deltaSec) {
  if (!latestState?.hasTrack) return;
  if (latestState.durationSec > 0) {
    const targetSec = Math.min(latestState.durationSec, Math.max(0, (latestState.currentTimeSec || 0) + deltaSec));
    latestState.currentTimeSec = targetSec;
    pendingSeekTarget = targetSec;
    seekLockUntil = Date.now() + 1200;
    const pct = (targetSec / latestState.durationSec) * 100;
    const timeText = formatTime(targetSec);
    setProgressVisual(pct, timeText);
    timePassedEl.textContent = timeText;
  }
  sendCommand('seekDelta', deltaSec);
}

btnShuffle.addEventListener('click', () => sendCommand('toggleShuffle'));
btnPrev.addEventListener('click', () => sendCommand('prev'));
btnBack10.addEventListener('click', () => triggerStepSeek(-10));
btnPlay.addEventListener('click', () => sendCommand('togglePlay'));
btnFwd10.addEventListener('click', () => triggerStepSeek(10));
btnNext.addEventListener('click', () => sendCommand('next'));
btnRepeat.addEventListener('click', () => sendCommand('toggleRepeat'));
btnMute.addEventListener('click', () => sendCommand('toggleMute'));
btnLike.addEventListener('click', () => sendCommand('toggleLike'));
btnFollow.addEventListener('click', () => sendCommand('toggleFollow'));
btnCopy.addEventListener('click', copySongLink);

resumeBtn?.addEventListener('click', () => sendWs({ type: 'RESUME_LAST_PLAYED' }));
clearResumeBtn?.addEventListener('click', () => sendWs({ type: 'CLEAR_LAST_PLAYED' }));

playUrlFormEl?.addEventListener('submit', (e) => {
  e.preventDefault();
  const raw = playUrlInputEl.value.trim();
  if (!raw) {
    playUrlErrorEl.classList.remove('hidden');
    return;
  }
  playUrlErrorEl.classList.add('hidden');
  const parsed = parseSoundCloudUrl(raw);
  if (parsed) {
    hideSearchResults();
    sendWs({ type: 'PLAY_URL', url: parsed.href });
    playUrlInputEl.value = '';
    playUrlInputEl.blur();
    return;
  }
  runSearch(raw, 0);
  playUrlInputEl.blur();
});

searchCloseBtn?.addEventListener('click', hideSearchResults);
queueClearBtn?.addEventListener('click', () => {
  sendWs({ type: 'QUEUE_CLEAR' });
});
searchLoadMoreBtn?.addEventListener('click', () => {
  if (isSearching || !activeSearchQuery) return;
  runSearch(activeSearchQuery, activeSearchOffset);
});

function getSeekRatioFromClientX(clientX) {
  const rect = progressRangeEl.getBoundingClientRect();
  if (!rect || !(rect.width > 0)) return 0;
  return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
}

function previewSeekRatio(ratio) {
  const clamped = Math.min(1, Math.max(0, ratio));
  pendingDragRatio = clamped;
  const dur = latestState?.durationSec || 0;
  const timeText = dur > 0 ? formatTime(clamped * dur) : '0:00';
  setProgressVisual(clamped * 100, timeText);
  if (dur > 0) {
    timePassedEl.textContent = timeText;
  }
}

function cancelSeekDrag() {
  isDraggingSeek = false;
  activeSeekPointerId = null;
  pendingDragRatio = null;
  progressRangeEl.classList.remove('dragging');
}

progressRangeEl.addEventListener('pointerdown', (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  if (!latestState?.hasTrack || !(latestState.durationSec > 0)) return;
  e.preventDefault();
  isDraggingSeek = true;
  activeSeekPointerId = e.pointerId ?? null;
  progressRangeEl.classList.add('dragging');
  try {
    if (e.pointerId !== undefined) progressRangeEl.setPointerCapture?.(e.pointerId);
  } catch {
    // Ignore capture errors
  }
  previewSeekRatio(getSeekRatioFromClientX(e.clientX));
});

progressRangeEl.addEventListener('pointermove', (e) => {
  if (!isDraggingSeek) return;
  if (activeSeekPointerId !== null && e.pointerId !== undefined && e.pointerId !== activeSeekPointerId) return;
  previewSeekRatio(getSeekRatioFromClientX(e.clientX));
});

progressRangeEl.addEventListener('pointerup', (e) => {
  if (!isDraggingSeek) return;
  if (activeSeekPointerId !== null && e.pointerId !== undefined && e.pointerId !== activeSeekPointerId) return;
  const ratio = Number.isFinite(e.clientX)
    ? getSeekRatioFromClientX(e.clientX)
    : (pendingDragRatio ?? 0);
  const pointerId = activeSeekPointerId;
  cancelSeekDrag();
  try {
    if (pointerId !== null) progressRangeEl.releasePointerCapture?.(pointerId);
  } catch {
    // Ignore capture release errors
  }
  if (!latestState?.durationSec) return;
  const targetSec = Math.min(latestState.durationSec, Math.max(0, Math.round(ratio * latestState.durationSec)));
  const pct = (targetSec / latestState.durationSec) * 100;
  const timeText = formatTime(targetSec);
  pendingSeekTarget = targetSec;
  seekLockUntil = Date.now() + 1200;
  setProgressVisual(pct, timeText);
  timePassedEl.textContent = timeText;
  sendCommand('seekToSec', targetSec);
});

progressRangeEl.addEventListener('pointercancel', cancelSeekDrag);
progressRangeEl.addEventListener('lostpointercapture', () => {
  if (isDraggingSeek) cancelSeekDrag();
});

volumeRangeEl.addEventListener('input', () => {
  isDraggingVolume = true;
  const pct = Number(volumeRangeEl.value);
  setVolumeVisual(pct);
  clearTimeout(volumeSendTimer);
  volumeSendTimer = setTimeout(() => {
    sendCommand('setVolume', pct / 100);
  }, 60);
});

volumeRangeEl.addEventListener('change', () => {
  clearTimeout(volumeSendTimer);
  const pct = Number(volumeRangeEl.value);
  sendCommand('setVolume', pct / 100);
  isDraggingVolume = false;
});

const releaseDrags = () => {
  isDraggingVolume = false;
};
window.addEventListener('pointerup', releaseDrags);
window.addEventListener('pointercancel', releaseDrags);

rememberDeviceEl?.addEventListener('change', () => {
  try {
    localStorage.setItem('scLanRemember', rememberDeviceEl.checked ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
});

(function init() {
  try {
    const savedRemember = localStorage.getItem('scLanRemember');
    if (rememberDeviceEl && savedRemember !== null) {
      rememberDeviceEl.checked = savedRemember !== '0';
    }
  } catch {
    // Ignore storage errors
  }

  const params = new URLSearchParams(location.search);
  const urlPin = params.get('pin');
  const savedToken = getSavedDeviceToken();
  const savedPin = sessionStorage.getItem('scLanPin');

  if (urlPin) {
    history.replaceState(null, '', '/');
    pinInputEl.value = urlPin;
    connectWebSocket(savedToken ? { pin: urlPin, token: savedToken } : { pin: urlPin });
  } else if (savedToken) {
    connectWebSocket({ token: savedToken });
  } else if (savedPin) {
    pinInputEl.value = savedPin;
    connectWebSocket({ pin: savedPin });
  } else {
    showPinView();
  }
})();
