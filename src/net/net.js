// Serverless WebRTC P2P multiplayer via Trystero (Nostr / MQTT / Torrent) + Local WS relay + configurable STUN/TURN ICE.
// Ported from RealTableTennis and extended for multi-player rooms (Host + up to 7 guests).

const STRATEGY_URLS = {
  nostr: 'https://esm.sh/@trystero-p2p/nostr@0.27.0',
  mqtt: 'https://esm.sh/@trystero-p2p/mqtt@0.27.0',
  torrent: 'https://esm.sh/@trystero-p2p/torrent@0.27.0',
};

export const WS_RELAY_CMD = 'npx --yes github:Amaan12/GrappleCity';
const OFFICIAL_PAGES_URL = 'https://amaan12.github.io/GrappleCity/';

export const NET_CFG = {
  APP_ID: 'grapplecity-p2p-v1',
  PROTOCOL: 1,
  MAX_PLAYERS: 8,
  TICK_MS: 25, // 40 Hz pose / 30 Hz bot snapshot cap
  HEARTBEAT_MS: 1500,
  HOST_TIMEOUT_MS: 7000,
  ICE_TIMEOUT_MS: 25000,
  HELLO_RETRY_MS: 1200,
  TURN_CREDENTIALS_URL: '',
  FORCE_TURN_RELAY: false,
  ROOM_CHARS: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  ROOM_LEN: 5,
};

export const DEFAULT_ICE_SERVERS = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:global.stun.twilio.com:3478',
    ],
  },
];

const ICE_STORAGE_KEY = 'grapplecity_ice_json';
const FORCE_TURN_STORAGE_KEY = 'grapplecity_force_turn';
const CALLSIGN_STORAGE_KEY = 'grapplecity_callsign';
const TURN_CACHE_TTL_MS = 60_000;
let cachedTurnFetch = { url: '', at: 0, servers: [] };

export function getSavedCallsign() {
  try {
    return localStorage.getItem(CALLSIGN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveCallsign(name) {
  try {
    localStorage.setItem(CALLSIGN_STORAGE_KEY, String(name || '').trim().slice(0, 12));
  } catch {}
}

export function getForceTurnRelay() {
  try {
    const saved = localStorage.getItem(FORCE_TURN_STORAGE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {}
  return Boolean(NET_CFG.FORCE_TURN_RELAY);
}

export function setForceTurnRelay(enabled) {
  const val = Boolean(enabled);
  NET_CFG.FORCE_TURN_RELAY = val;
  try {
    localStorage.setItem(FORCE_TURN_STORAGE_KEY, val ? '1' : '0');
  } catch {}
  return val;
}

export function generateRoomCode() {
  let code = '';
  for (let i = 0; i < NET_CFG.ROOM_LEN; i++) {
    code += NET_CFG.ROOM_CHARS[Math.floor(Math.random() * NET_CFG.ROOM_CHARS.length)];
  }
  return code;
}

export function sanitizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

export function getLaunchParamsFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = sanitizeRoomCode(params.get('room'));
    const relay = params.get('relay') || (params.get('ws') ? 'ws' : '');
    const ws = (params.get('ws') || '').trim();
    const pub = (params.get('pub') || '').trim();
    const role = (params.get('role') || '').trim().toLowerCase();
    return {
      room: code.length >= 3 ? code : '',
      relay,
      ws,
      pub,
      role: role === 'host' ? 'host' : role === 'guest' ? 'guest' : '',
    };
  } catch {
    return { room: '', relay: '', ws: '', pub: '', role: '' };
  }
}

export function buildInviteUrl(code, opts = {}) {
  const { relay, wsUrl, pubUrl } = opts;
  const shareWs = pubUrl || wsUrl;
  const isLocalHost =
    typeof window !== 'undefined' && /^(127\.0\.0\.1|localhost)$/i.test(window.location.hostname);
  let url = new URL(window.location.href);
  if (relay === 'ws' && shareWs && isLocalHost) {
    url = new URL(OFFICIAL_PAGES_URL);
  }

  url.searchParams.delete('role');
  url.searchParams.delete('pub');
  if (code) {
    url.searchParams.set('room', code);
  } else {
    url.searchParams.delete('room');
  }
  if (relay === 'ws' && shareWs) {
    url.searchParams.set('relay', 'ws');
    url.searchParams.set('ws', shareWs);
  } else if (relay && relay !== 'nostr') {
    url.searchParams.set('relay', relay);
    url.searchParams.delete('ws');
  } else if (!code) {
    url.searchParams.delete('relay');
    url.searchParams.delete('ws');
  }
  return url.toString();
}

export function setRoomInUrl(code, opts = {}) {
  try {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set('room', code);
    else {
      url.searchParams.delete('room');
      url.searchParams.delete('relay');
      url.searchParams.delete('ws');
      url.searchParams.delete('pub');
      url.searchParams.delete('role');
    }
    if (opts.relay === 'ws' && opts.wsUrl) {
      url.searchParams.set('relay', 'ws');
      url.searchParams.set('ws', opts.wsUrl);
    } else if (code && opts.relay && opts.relay !== 'nostr') {
      url.searchParams.set('relay', opts.relay);
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history restrictions in sandboxed iframes
  }
}

export function getSavedIceJson() {
  try {
    return localStorage.getItem(ICE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function normalizeIceList(parsed) {
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.iceServers)
      ? parsed.iceServers
      : [parsed];
  for (const item of list) {
    if (!item || (!item.urls && !item.url)) {
      throw new Error('Each ICE entry must have a "urls" field');
    }
  }
  return list;
}

function isHttpUrl(str) {
  return /^https?:\/\//i.test(str);
}

async function fetchTurnServersFromUrl(url) {
  const now = Date.now();
  if (cachedTurnFetch.url === url && now - cachedTurnFetch.at < TURN_CACHE_TTL_MS) {
    return cachedTurnFetch.servers;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return [];
    const parsed = await res.json();
    const list = normalizeIceList(parsed);
    cachedTurnFetch = { url, at: now, servers: list };
    return list;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function saveIceJson(raw) {
  try {
    const trimmed = String(raw || '').trim();
    cachedTurnFetch = { url: '', at: 0, servers: [] };
    if (!trimmed) {
      localStorage.removeItem(ICE_STORAGE_KEY);
      return { ok: true, mode: 'default', iceServers: DEFAULT_ICE_SERVERS };
    }
    if (isHttpUrl(trimmed)) {
      new URL(trimmed);
      localStorage.setItem(ICE_STORAGE_KEY, trimmed);
      return { ok: true, mode: 'url', iceServers: DEFAULT_ICE_SERVERS };
    }
    const parsed = JSON.parse(trimmed);
    const list = normalizeIceList(parsed);
    localStorage.setItem(ICE_STORAGE_KEY, trimmed);
    return { ok: true, mode: 'json', iceServers: [...DEFAULT_ICE_SERVERS, ...list] };
  } catch (err) {
    return { ok: false, error: err.message || 'Invalid ICE JSON or TURN URL' };
  }
}

async function getActiveIceServers() {
  const raw = getSavedIceJson().trim();
  if (raw) {
    if (isHttpUrl(raw)) {
      const remote = await fetchTurnServersFromUrl(raw);
      return remote.length ? [...DEFAULT_ICE_SERVERS, ...remote] : DEFAULT_ICE_SERVERS;
    }
    try {
      const list = normalizeIceList(JSON.parse(raw));
      return [...DEFAULT_ICE_SERVERS, ...list];
    } catch {
      return DEFAULT_ICE_SERVERS;
    }
  }
  if (NET_CFG.TURN_CREDENTIALS_URL) {
    const remote = await fetchTurnServersFromUrl(NET_CFG.TURN_CREDENTIALS_URL);
    if (remote.length) return [...DEFAULT_ICE_SERVERS, ...remote];
  }
  return DEFAULT_ICE_SERVERS;
}

function estimatePayloadBytes(obj) {
  try {
    return JSON.stringify(obj).length + 48;
  } catch {
    return 64;
  }
}

async function inspectPeerStats(peerInfo) {
  if (peerInfo?.wsRelay) {
    return { natType: 'Local WS', bytesSent: 0, bytesReceived: 0, statsRttMs: null };
  }
  const pc = peerInfo?.connection || (typeof peerInfo?.getStats === 'function' ? peerInfo : null);
  const baseNat = peerInfo?.direct === false ? 'Relayed (Mesh)' : 'P2P';
  if (!pc || typeof pc.getStats !== 'function') {
    return { natType: baseNat, bytesSent: 0, bytesReceived: 0, statsRttMs: null };
  }
  try {
    const stats = await pc.getStats();
    let localType = '';
    let remoteType = '';
    let nominatedPair = null;
    let dcBytesSent = 0;
    let dcBytesRecv = 0;
    stats.forEach((report) => {
      if (report.type === 'transport' && report.selectedCandidatePairId) {
        nominatedPair = stats.get(report.selectedCandidatePairId);
      }
      if (report.type === 'data-channel') {
        dcBytesSent += report.bytesSent || 0;
        dcBytesRecv += report.bytesReceived || 0;
      }
    });
    if (!nominatedPair) {
      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) {
          nominatedPair = report;
        }
      });
    }
    let natType = 'Direct P2P';
    let bytesSent = dcBytesSent;
    let bytesReceived = dcBytesRecv;
    let statsRttMs = null;
    if (nominatedPair) {
      localType = stats.get(nominatedPair.localCandidateId)?.candidateType || '';
      remoteType = stats.get(nominatedPair.remoteCandidateId)?.candidateType || '';
      if (typeof nominatedPair.bytesSent === 'number' && nominatedPair.bytesSent > 0) {
        bytesSent = nominatedPair.bytesSent;
      }
      if (typeof nominatedPair.bytesReceived === 'number' && nominatedPair.bytesReceived > 0) {
        bytesReceived = nominatedPair.bytesReceived;
      }
      if (typeof nominatedPair.currentRoundTripTime === 'number' && nominatedPair.currentRoundTripTime > 0) {
        statsRttMs = Math.round(nominatedPair.currentRoundTripTime * 1000);
      }
    }
    if (localType === 'relay' || remoteType === 'relay') natType = 'TURN Relay';
    else if (localType === 'srflx' || remoteType === 'srflx' || localType === 'prflx' || remoteType === 'prflx') {
      natType = 'STUN NAT';
    } else if (localType === 'host' && remoteType === 'host') {
      natType = 'Direct LAN';
    }
    return { natType, bytesSent, bytesReceived, statsRttMs };
  } catch {
    return { natType: 'P2P', bytesSent: 0, bytesReceived: 0, statsRttMs: null };
  }
}

/**
 * Trystero-compatible room client backed by a self-hosted WebSocket relay (`relay.mjs` + Cloudflare tunnel).
 */
function createWsRoom(wsBaseUrl, roomName) {
  let cleanBase = String(wsBaseUrl || '').trim();
  if (/^https?:\/\//i.test(cleanBase)) {
    cleanBase = cleanBase.replace(/^http/i, 'ws');
  }
  const url = new URL(cleanBase);
  url.searchParams.set('room', roomName);

  const ws = new WebSocket(url.toString());
  const peers = new Set();
  const actionHandlers = new Map();
  const joinListeners = [];
  const leaveListeners = [];
  const errListeners = [];
  const pingWaiters = new Map();
  let selfPeerId = '';
  let nextPingId = 1;
  let closed = false;

  let resolveSelf;
  let rejectSelf;
  const selfPromise = new Promise((res, rej) => {
    resolveSelf = res;
    rejectSelf = rej;
  });

  const connTimer = setTimeout(() => {
    if (!selfPeerId && !closed) {
      rejectSelf(new Error('WebSocket relay connection timed out'));
      try { ws.close(); } catch {}
    }
  }, 8000);

  ws.onerror = () => {
    const err = new Error(`Could not connect to WS relay (${cleanBase})`);
    if (!selfPeerId) rejectSelf(err);
    for (const cb of errListeners) cb(err);
  };

  ws.onclose = () => {
    clearTimeout(connTimer);
    if (!selfPeerId && !closed) {
      rejectSelf(new Error('WebSocket relay closed before handshake'));
    }
    closed = true;
    for (const pid of peers) {
      for (const cb of leaveListeners) cb({ peerId: pid });
    }
    peers.clear();
  };

  ws.onmessage = (e) => {
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (!msg || !msg.t) return;
    if (msg.t === 'self') {
      clearTimeout(connTimer);
      selfPeerId = msg.peerId;
      for (const pid of msg.peers || []) {
        peers.add(pid);
        for (const cb of joinListeners) cb({ peerId: pid });
      }
      resolveSelf({ peerId: selfPeerId });
    } else if (msg.t === 'peer_join' && msg.peerId) {
      peers.add(msg.peerId);
      for (const cb of joinListeners) cb({ peerId: msg.peerId });
    } else if (msg.t === 'peer_leave' && msg.peerId) {
      peers.delete(msg.peerId);
      for (const cb of leaveListeners) cb({ peerId: msg.peerId });
    } else if (msg.t === 'pong' && msg.id != null) {
      const waiter = pingWaiters.get(msg.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        pingWaiters.delete(msg.id);
        waiter.resolve(Math.max(1, Math.round(performance.now() - waiter.at)));
      }
    } else if (msg.t === 'msg' && msg.action) {
      const list = actionHandlers.get(msg.action);
      if (list) {
        for (const cb of list) cb(msg.data, { peerId: msg.from });
      }
    }
  };

  return {
    getSelf: () => selfPromise,
    onError: (cb) => errListeners.push(cb),
    onPeerJoin: (cb, opts) => {
      joinListeners.push(cb);
      if (opts?.replay) {
        for (const pid of peers) cb({ peerId: pid });
      }
    },
    onPeerLeave: (cb) => leaveListeners.push(cb),
    getPeers: () => {
      const map = {};
      for (const pid of peers) map[pid] = { direct: false, wsRelay: true };
      return map;
    },
    ping: () =>
      new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error('Socket closed'));
          return;
        }
        const id = nextPingId++;
        const at = performance.now();
        const timer = setTimeout(() => {
          pingWaiters.delete(id);
          reject(new Error('Ping timeout'));
        }, 1800);
        pingWaiters.set(id, { resolve, at, timer });
        ws.send(JSON.stringify({ t: 'ping', id, at }));
      }),
    makeAction: (actionName) => {
      const list = [];
      actionHandlers.set(actionName, list);
      return {
        send: async (data, opts = {}) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ t: 'msg', action: actionName, data, target: opts.target }));
          }
        },
        onMessage: (cb) => list.push(cb),
      };
    },
    leave: async () => {
      closed = true;
      clearTimeout(connTimer);
      try { ws.close(); } catch {}
    },
  };
}

/**
 * Multi-player P2P Network (star topology: Host is authoritative & relays guest poses/events to other guests).
 */
export class P2PNetwork {
  constructor(callbacks = {}) {
    this.onStatus = callbacks.onStatus || (() => {});
    this.onPing = callbacks.onPing || (() => {});
    this.onRemotePose = callbacks.onRemotePose || (() => {});
    this.onClientInput = callbacks.onClientInput || (() => {});
    this.onSnapshot = callbacks.onSnapshot || (() => {});
    this.onReliableMessage = callbacks.onReliableMessage || (() => {});
    this.onGuestHello = callbacks.onGuestHello || null;
    this.onGuestLeave = callbacks.onGuestLeave || (() => {});
    this.onWelcome = callbacks.onWelcome || (() => {});
    this.onConnected = callbacks.onConnected || (() => {});
    this.onDisconnected = callbacks.onDisconnected || (() => {});
    this.onTrafficRate = callbacks.onTrafficRate || (() => {});

    this.role = null; // 'host' | 'guest' | null
    this.strategy = 'nostr';
    this.wsUrl = '';
    this.pubWsUrl = '';
    this.roomCode = '';
    this.playerName = 'PLAYER';
    this.selfId = 'local';
    this.room = null;
    this.act = null;
    this.connected = false;

    this.rttMs = null; // guest->host RTT (or avg guest RTT on host)
    this.remoteRttMs = null;
    this.natType = '';
    this.remoteNat = '';
    this.simExtraPingMs = 0;
    this._hostSimPingMs = 0;
    this.txRate = 0;
    this.rxRate = 0;
    this.txKbps = 0;
    this.rxKbps = 0;
    this.totalBytes = 0;

    // Host tracks multiple accepted guests; Guest tracks its single hostPeerId
    this._hostPeerId = '';
    this.guests = new Map(); // peerId -> { name, rttMs, natType, lastSeen }
    this._connectedPeers = new Set();
    this._wiredPeers = new Set();
    this._sawSignalingPeer = false;
    this._iceFailed = false;
    this._lastHostMsgAt = 0;
    this._connectEpoch = 0;

    this._txCountWindow = 0;
    this._rxCountWindow = 0;
    this._txBytesAppWindow = 0;
    this._rxBytesAppWindow = 0;
    this._totalAppBytes = 0;
    this._prevWireSent = 0;
    this._prevWireRecv = 0;
    this._prevWireAt = 0;
    this._hasWireStats = false;

    this._joinTimer = null;
    this._monitorTimer = null;
    this._hbTimer = null;
    this._helloRetryTimer = null;
    this._preConnectDiagTimer = null;
    this._rateTimer = null;
  }

  get peerCount() {
    if (this.role === 'host') return this.guests.size;
    return this._hostPeerId ? 1 : 0;
  }

  setSimExtraPing(ms) {
    this.simExtraPingMs = Math.max(0, Math.min(200, Math.round(Number(ms) || 0)));
  }

  _withHostSimDelay(fn) {
    const oneWay = this.role === 'host' && this.simExtraPingMs > 0 ? this.simExtraPingMs * 0.5 : 0;
    if (oneWay > 0) {
      const epoch = this._connectEpoch;
      setTimeout(() => {
        if (this._connectEpoch === epoch) fn();
      }, oneWay);
    } else {
      fn();
    }
  }

  _clearTimers() {
    for (const key of ['_joinTimer', '_helloRetryTimer', '_preConnectDiagTimer', '_monitorTimer', '_hbTimer', '_rateTimer']) {
      if (this[key]) {
        clearInterval(this[key]);
        clearTimeout(this[key]);
        this[key] = null;
      }
    }
  }

  _trackTx(payload) {
    this._txCountWindow++;
    const b = estimatePayloadBytes(payload);
    this._txBytesAppWindow += b;
    this._totalAppBytes += b;
  }

  _trackRx(payload) {
    this._rxCountWindow++;
    const b = estimatePayloadBytes(payload);
    this._rxBytesAppWindow += b;
    this._totalAppBytes += b;
  }

  _emitTraffic() {
    this.onTrafficRate({
      txRate: this.txRate,
      rxRate: this.rxRate,
      txKbps: this.txKbps,
      rxKbps: this.rxKbps,
      totalBytes: this.totalBytes,
      rttMs: this.rttMs,
      natType: this.natType,
      remoteRttMs: this.remoteRttMs,
      remoteNat: this.remoteNat,
    });
  }

  _emitStatus(phase, text, extra = {}) {
    this.onStatus({
      phase,
      role: this.role,
      strategy: this.strategy,
      roomCode: this.roomCode,
      peerCount: this.peerCount,
      rttMs: this.rttMs,
      remoteRttMs: this.remoteRttMs,
      natType: this.natType,
      remoteNat: this.remoteNat,
      txRate: this.txRate,
      rxRate: this.rxRate,
      txKbps: this.txKbps,
      rxKbps: this.rxKbps,
      totalBytes: this.totalBytes,
      text,
      ...extra,
    });
  }

  async _connect({ targetRole, code, name, strategy, wsUrl = '', pubWsUrl = '' }) {
    await this.disconnect();
    const myEpoch = ++this._connectEpoch;

    this.role = targetRole;
    this.strategy = strategy === 'ws' ? 'ws' : STRATEGY_URLS[strategy] ? strategy : 'nostr';
    this.wsUrl = wsUrl.trim();
    this.pubWsUrl = pubWsUrl.trim();
    this.roomCode = sanitizeRoomCode(code) || generateRoomCode();
    this.playerName = String(name || 'PLAYER').trim().toUpperCase().slice(0, 12) || 'PLAYER';

    if (this.strategy === 'ws' && !this.wsUrl) {
      this._emitStatus('error', 'Paste WS URL or run node relay.mjs first');
      return { ok: false, error: 'Missing Local WS relay URL' };
    }

    this._emitStatus('signaling', `Connecting ${this.strategy.toUpperCase()}...`);

    try {
      const roomName = `grapplecity-v${NET_CFG.PROTOCOL}-${this.roomCode}`;
      let joinedRoom;
      if (this.strategy === 'ws') {
        joinedRoom = createWsRoom(this.wsUrl, roomName);
      } else {
        const [mod, iceServers] = await Promise.all([
          import(/* @vite-ignore */ STRATEGY_URLS[this.strategy]),
          getActiveIceServers(),
        ]);
        if (myEpoch !== this._connectEpoch) return { ok: false, error: 'Cancelled' };
        joinedRoom = mod.joinRoom(
          {
            appId: NET_CFG.APP_ID,
            rtcConfig: {
              iceServers,
              iceCandidatePoolSize: 4,
              iceTransportPolicy: getForceTurnRelay() ? 'relay' : 'all',
            },
          },
          roomName
        );
      }
      this.room = joinedRoom;
      if (typeof joinedRoom.getSelf === 'function') {
        const selfInfo = await joinedRoom.getSelf();
        this.selfId = targetRole === 'host' ? 'host' : (selfInfo?.peerId || 'guest');
      } else {
        this.selfId = targetRole === 'host' ? 'host' : `g_${Math.random().toString(36).slice(2, 8)}`;
      }
      if (myEpoch !== this._connectEpoch) {
        try { await joinedRoom.leave(); } catch {}
        return { ok: false, error: 'Cancelled' };
      }

      this.act = {
        hello: joinedRoom.makeAction('hello'),
        welcome: joinedRoom.makeAction('welcome'),
        reject: joinedRoom.makeAction('reject'),
        pose: joinedRoom.makeAction('pose'),
        inp: joinedRoom.makeAction('inp'),
        snap: joinedRoom.makeAction('snap'),
        ev: joinedRoom.makeAction('ev'),
        hb: joinedRoom.makeAction('hb'),
      };

      setRoomInUrl(this.roomCode, { relay: this.strategy, wsUrl: this.wsUrl });

      this._rateTimer = setInterval(() => {
        this.txRate = this._txCountWindow;
        this.rxRate = this._rxCountWindow;
        this._txCountWindow = 0;
        this._rxCountWindow = 0;
        if (!this._hasWireStats) {
          this.txKbps = this._txBytesAppWindow / 1024;
          this.rxKbps = this._rxBytesAppWindow / 1024;
          this.totalBytes = this._totalAppBytes;
        }
        this._txBytesAppWindow = 0;
        this._rxBytesAppWindow = 0;
        this._emitTraffic();
      }, 1000);

      joinedRoom.onError?.((err) => {
        this._emitStatus('error', err?.message || 'Signaling/WebRTC error');
      });

      const wireDiag = (peerId, pcOverride = null) => {
        const peerInfo = this.room?.getPeers?.()?.[peerId];
        const pc = pcOverride || peerInfo?.connection || (typeof peerInfo?.getStats === 'function' ? peerInfo : null);
        if (!pc) return;
        const evaluate = () => {
          const st = pc.iceConnectionState || pc.connectionState;
          if (st === 'failed') {
            this._iceFailed = true;
            if (this.role === 'guest' && !this._hostPeerId) {
              this.natType = 'Blocked';
              this._emitStatus(
                'blocked',
                'NAT/Firewall blocked direct P2P (configure TURN in ICE drawer or switch MQTT/Torrent/Local WS)'
              );
            }
          }
        };
        if (!this._wiredPeers.has(peerId)) {
          this._wiredPeers.add(peerId);
          pc.addEventListener?.('iceconnectionstatechange', evaluate);
          pc.addEventListener?.('connectionstatechange', evaluate);
        }
        evaluate();
      };

      const sampleHostMetrics = async () => {
        if (!this.room || this.role !== 'host' || this.guests.size === 0) return;
        let totalSent = 0;
        let totalRecv = 0;
        let sumRtt = 0;
        let rttCount = 0;
        const natSet = new Set();

        for (const [pid, entry] of this.guests.entries()) {
          let pingMs = null;
          try {
            const p = await this.room.ping(pid);
            if (typeof p === 'number') pingMs = Math.round(p);
          } catch {}
          const peerInfo = this.room.getPeers?.()?.[pid];
          const info = await inspectPeerStats(peerInfo);
          entry.natType = info.natType || entry.natType;
          if (info.natType) natSet.add(info.natType);
          const chosenPing = pingMs ?? info.statsRttMs;
          if (typeof chosenPing === 'number') {
            entry.rttMs = chosenPing + this.simExtraPingMs;
            sumRtt += entry.rttMs;
            rttCount++;
          }
          totalSent += info.bytesSent;
          totalRecv += info.bytesReceived;
        }

        if (rttCount > 0) {
          this.rttMs = Math.round(sumRtt / rttCount);
          this.onPing(this.rttMs);
        }
        if (natSet.size > 0) {
          this.natType = Array.from(natSet).join('/');
        }
        const now = performance.now();
        if (totalSent + totalRecv > 0) {
          this._hasWireStats = true;
          if (this._prevWireAt > 0 && now > this._prevWireAt) {
            const elapsedSec = (now - this._prevWireAt) / 1000;
            this.txKbps = Math.max(0, (totalSent - this._prevWireSent) / 1024 / elapsedSec);
            this.rxKbps = Math.max(0, (totalRecv - this._prevWireRecv) / 1024 / elapsedSec);
          }
          this._prevWireSent = totalSent;
          this._prevWireRecv = totalRecv;
          this._prevWireAt = now;
          this.totalBytes = totalSent + totalRecv;
        }
        this._emitTraffic();
        this._emitStatus('connected', `Host · ${this.guests.size + 1}/${NET_CFG.MAX_PLAYERS} in ${this.roomCode}`);
      };

      const sampleGuestMetrics = async () => {
        if (!this.room || this.role !== 'guest' || !this._hostPeerId) return;
        if (Date.now() - this._lastHostMsgAt > NET_CFG.HOST_TIMEOUT_MS) {
          this._clearTimers();
          this.connected = false;
          this._emitStatus('disconnected', 'Host timed out');
          this.onDisconnected('Connection to Host timed out');
          return;
        }
        let pingMs = null;
        try {
          const p = await this.room.ping(this._hostPeerId);
          if (typeof p === 'number') pingMs = Math.round(p);
        } catch {}
        const peerInfo = this.room.getPeers?.()?.[this._hostPeerId];
        const info = await inspectPeerStats(peerInfo);
        this.natType = info.natType || this.natType;
        const chosenPing = pingMs ?? info.statsRttMs;
        if (typeof chosenPing === 'number') {
          this.rttMs = chosenPing + this._hostSimPingMs;
          this.onPing(this.rttMs);
        }
        const now = performance.now();
        if (info.bytesSent + info.bytesReceived > 0) {
          this._hasWireStats = true;
          if (this._prevWireAt > 0 && now > this._prevWireAt) {
            const elapsedSec = (now - this._prevWireAt) / 1000;
            this.txKbps = Math.max(0, (info.bytesSent - this._prevWireSent) / 1024 / elapsedSec);
            this.rxKbps = Math.max(0, (info.bytesReceived - this._prevWireRecv) / 1024 / elapsedSec);
          }
          this._prevWireSent = info.bytesSent;
          this._prevWireRecv = info.bytesReceived;
          this._prevWireAt = now;
          this.totalBytes = info.bytesSent + info.bytesReceived;
        }
        this._emitTraffic();
        this._emitStatus('connected', `Room ${this.roomCode} (${this.natType})`);
      };

      if (this.role === 'host') {
        this.natType = 'Host';
        this.rttMs = null;
        this.connected = true;
        this._emitStatus('hosting', `Hosting ${this.roomCode} (1/${NET_CFG.MAX_PLAYERS})`);

        joinedRoom.onPeerJoin((info) => {
          const peerId = info?.peerId || info;
          this._connectedPeers.add(peerId);
          wireDiag(peerId);
        }, { replay: true });

        joinedRoom.onPeerLeave((info) => {
          const peerId = info?.peerId || info;
          this._connectedPeers.delete(peerId);
          if (this.guests.has(peerId)) {
            const entry = this.guests.get(peerId);
            this.guests.delete(peerId);
            this.onGuestLeave(peerId, entry);
            if (this.guests.size === 0) {
              this.natType = 'Host';
              this.rttMs = null;
              this._emitStatus('hosting', `Waiting in ${this.roomCode} (1/${NET_CFG.MAX_PLAYERS})`);
            } else {
              this._emitStatus('connected', `Host · ${this.guests.size + 1}/${NET_CFG.MAX_PLAYERS} in ${this.roomCode}`);
            }
          }
        });

        this.act.hello.onMessage((data, meta) => {
          const peerId = meta?.peerId;
          if (!peerId) return;
          this._trackRx(data);
          this._connectedPeers.add(peerId);
          const isNew = !this.guests.has(peerId);
          if (isNew && this.guests.size + 1 >= NET_CFG.MAX_PLAYERS) {
            this.act.reject.send({ reason: `Room full (${NET_CFG.MAX_PLAYERS}/${NET_CFG.MAX_PLAYERS})` }, { target: peerId }).catch(() => {});
            return;
          }
          const guestName = String(data?.name || 'PLAYER').trim().toUpperCase().slice(0, 12) || 'PLAYER';
          this.guests.set(peerId, {
            name: guestName,
            rttMs: this.guests.get(peerId)?.rttMs ?? null,
            natType: this.guests.get(peerId)?.natType || 'P2P',
            lastSeen: Date.now(),
          });
          const welcomePayload = this.onGuestHello ? this.onGuestHello(peerId, { ...data, name: guestName }) : {};
          welcomePayload.assignedId = peerId;
          this._trackTx(welcomePayload);
          this.act.welcome.send(welcomePayload, { target: peerId }).catch(() => {});
          this._emitStatus('connected', `Host · ${this.guests.size + 1}/${NET_CFG.MAX_PLAYERS} in ${this.roomCode}`);
          if (isNew) {
            this.onConnected('host', { peerId, name: guestName });
          }
          setTimeout(() => sampleHostMetrics(), 450);
        });

        this.act.pose.onMessage((data, meta) => {
          const peerId = meta?.peerId;
          if (!peerId || !this.guests.has(peerId)) return;
          this._trackRx(data);
          this.guests.get(peerId).lastSeen = Date.now();
          const tagged = { ...data, id: peerId };
          // Relay pose to all other guests so 3+ player rooms see everyone!
          if (this.guests.size > 1) {
            for (const otherId of this.guests.keys()) {
              if (otherId !== peerId) {
                this.act.pose.send(tagged, { target: otherId }).catch(() => {});
              }
            }
          }
          this._withHostSimDelay(() => this.onRemotePose(tagged, peerId));
        });

        this.act.inp.onMessage((data, meta) => {
          const peerId = meta?.peerId;
          if (!peerId || !this.guests.has(peerId)) return;
          this._trackRx(data);
          this.guests.get(peerId).lastSeen = Date.now();
          this._withHostSimDelay(() => this.onClientInput(data, peerId));
        });

        this.act.ev.onMessage((data, meta) => {
          const peerId = meta?.peerId;
          if (!peerId || !this.guests.has(peerId)) return;
          this._trackRx(data);
          this.guests.get(peerId).lastSeen = Date.now();
          this._withHostSimDelay(() => this.onReliableMessage(data, peerId));
        });

        this.act.hb.onMessage((data, meta) => {
          const peerId = meta?.peerId;
          if (!peerId || !this.guests.has(peerId)) return;
          this._trackRx(data);
          const entry = this.guests.get(peerId);
          entry.lastSeen = Date.now();
          if (typeof data?.rtt === 'number') entry.rttMs = data.rtt;
          if (data?.nat) entry.natType = data.nat;
          this._emitTraffic();
        });

        this._hbTimer = setInterval(() => {
          if (this.guests.size > 0) {
            const pkt = { t: Date.now(), rtt: this.rttMs, nat: this.natType, simPing: this.simExtraPingMs };
            this._trackTx(pkt);
            for (const pid of this.guests.keys()) {
              this.act.hb.send(pkt, { target: pid }).catch(() => {});
            }
          }
        }, NET_CFG.HEARTBEAT_MS);

        this._monitorTimer = setInterval(() => sampleHostMetrics(), 1500);
        return { ok: true, roomCode: this.roomCode };
      }

      // Guest role
      this.natType = 'Signaling';
      this._emitStatus('joining', `Joining ${this.roomCode}...`);

      const sendHelloTo = (peerId) => {
        if (!this.act || this._hostPeerId) return;
        this.act.hello.send({ name: this.playerName, v: NET_CFG.PROTOCOL }, { target: peerId }).catch(() => {});
      };

      joinedRoom.onPeerJoin((info) => {
        const peerId = info?.peerId || info;
        this._connectedPeers.add(peerId);
        this._sawSignalingPeer = true;
        wireDiag(peerId);
        sendHelloTo(peerId);
      }, { replay: true });

      this._helloRetryTimer = setInterval(() => {
        if (!this.act || this.role !== 'guest' || this._hostPeerId) return;
        for (const pid of this._connectedPeers) sendHelloTo(pid);
      }, NET_CFG.HELLO_RETRY_MS);

      this._preConnectDiagTimer = setInterval(() => {
        if (!this.room || this.role !== 'guest' || this._hostPeerId) return;
        const peersMap = this.room.getPeers?.() || {};
        for (const [pid, pInfo] of Object.entries(peersMap)) {
          this._sawSignalingPeer = true;
          wireDiag(pid, pInfo?.connection || (typeof pInfo?.getStats === 'function' ? pInfo : null));
        }
      }, 750);

      joinedRoom.onPeerLeave((info) => {
        const peerId = info?.peerId || info;
        this._connectedPeers.delete(peerId);
        if (peerId === this._hostPeerId) {
          this._clearTimers();
          this.connected = false;
          this._emitStatus('disconnected', 'Host left the room');
          this.onDisconnected('Host left the room');
        }
      });

      this.act.reject.onMessage((data) => {
        this._clearTimers();
        this.connected = false;
        const reason = data?.reason || 'Unable to join room';
        this._emitStatus('rejected', reason);
        this.onDisconnected(reason);
      });

      this.act.welcome.onMessage((data, meta) => {
        const peerId = meta?.peerId;
        if (!peerId || !data) return;
        for (const k of ['_joinTimer', '_helloRetryTimer', '_preConnectDiagTimer']) {
          if (this[k]) { clearInterval(this[k]); clearTimeout(this[k]); this[k] = null; }
        }
        this._trackRx(data);
        this._hostPeerId = peerId;
        if (data.assignedId) this.selfId = data.assignedId;
        this.connected = true;
        this._lastHostMsgAt = Date.now();
        this.natType = 'P2P';
        this.onWelcome(data, peerId);
        this.onConnected('guest', data);
        this._emitStatus('connected', `Connected to ${this.roomCode}`);
        setTimeout(sampleGuestMetrics, 450);
        this._monitorTimer = setInterval(sampleGuestMetrics, 1500);
        this._hbTimer = setInterval(() => {
          if (this.connected && this._hostPeerId) {
            const pkt = { t: Date.now(), rtt: this.rttMs, nat: this.natType };
            this._trackTx(pkt);
            this.act.hb.send(pkt, { target: this._hostPeerId }).catch(() => {});
          }
        }, NET_CFG.HEARTBEAT_MS);
      });

      this.act.pose.onMessage((data, meta) => {
        if (meta?.peerId !== this._hostPeerId) return;
        this._trackRx(data);
        this._lastHostMsgAt = Date.now();
        this.onRemotePose(data, data?.id || 'host');
      });

      this.act.snap.onMessage((data, meta) => {
        if (meta?.peerId !== this._hostPeerId) return;
        this._trackRx(data);
        this._lastHostMsgAt = Date.now();
        this.onSnapshot(data);
      });

      this.act.ev.onMessage((data, meta) => {
        if (meta?.peerId !== this._hostPeerId) return;
        this._trackRx(data);
        this._lastHostMsgAt = Date.now();
        this.onReliableMessage(data, 'host');
      });

      this.act.hb.onMessage((data, meta) => {
        if (meta?.peerId === this._hostPeerId) {
          this._trackRx(data);
          this._lastHostMsgAt = Date.now();
          if (typeof data?.rtt === 'number') this.remoteRttMs = data.rtt;
          if (data?.nat) this.remoteNat = data.nat;
          if (typeof data?.simPing === 'number') this._hostSimPingMs = data.simPing;
          this._emitTraffic();
        }
      });

      this._joinTimer = setTimeout(() => {
        if (this.role !== 'guest' || this._hostPeerId) return;
        let text = 'Host did not respond in time';
        if (this._iceFailed) {
          text = 'Symmetric NAT / firewall blocked P2P — add TURN in ICE drawer or try MQTT/Torrent/Local WS';
        } else if (!this._sawSignalingPeer) {
          text = `No peer found in room ${this.roomCode} on ${this.strategy.toUpperCase()}`;
        }
        this._emitStatus('blocked', text);
        this.onDisconnected(text);
      }, NET_CFG.ICE_TIMEOUT_MS);

      return { ok: true, roomCode: this.roomCode };
    } catch (err) {
      this._emitStatus('error', err?.message || 'Connection failed');
      return { ok: false, error: err?.message || 'Connection failed' };
    }
  }

  async hostRoom({ name, strategy = 'nostr', wsUrl = '', pubWsUrl = '', code = '' } = {}) {
    const res = await this._connect({ targetRole: 'host', code, name, strategy, wsUrl, pubWsUrl });
    return res.ok ? res.roomCode : null;
  }

  async joinRoom(code, { name, strategy = 'nostr', wsUrl = '', pubWsUrl = '' } = {}) {
    const clean = sanitizeRoomCode(code);
    if (clean.length < 3) {
      this._emitStatus('error', 'Enter room code');
      return false;
    }
    const res = await this._connect({ targetRole: 'guest', code: clean, name, strategy, wsUrl, pubWsUrl });
    return res.ok;
  }

  sendInput(pkt) {
    if (this.role !== 'guest' || !this.act?.inp || !this._hostPeerId) return;
    this._trackTx(pkt);
    this.act.inp.send(pkt, { target: this._hostPeerId }).catch(() => {});
  }

  sendPose(pose) {
    if (!this.act?.pose) return;
    if (this.role === 'host') {
      if (this.guests.size === 0) return;
      const pkt = { ...pose, id: 'host' };
      this._trackTx(pkt);
      this._withHostSimDelay(() => {
        if (!this.act?.pose) return;
        for (const pid of this.guests.keys()) {
          this.act.pose.send(pkt, { target: pid }).catch(() => {});
        }
      });
    } else if (this.role === 'guest' && this._hostPeerId) {
      const pkt = { ...pose, id: this.selfId };
      this._trackTx(pkt);
      this.act.pose.send(pkt, { target: this._hostPeerId }).catch(() => {});
    }
  }

  sendSnapshot(snap) {
    if (this.role !== 'host' || !this.act?.snap || this.guests.size === 0) return;
    this._trackTx(snap);
    this._withHostSimDelay(() => {
      if (this.role !== 'host' || !this.act?.snap) return;
      for (const pid of this.guests.keys()) {
        this.act.snap.send(snap, { target: pid }).catch(() => {});
      }
    });
  }

  sendReliable(obj, targetPeerId = null, excludePeerId = null) {
    if (!this.act?.ev) return;
    if (this.role === 'host') {
      if (this.guests.size === 0) return;
      this._trackTx(obj);
      this._withHostSimDelay(() => {
        if (!this.act?.ev) return;
        if (targetPeerId) {
          if (this.guests.has(targetPeerId)) {
            this.act.ev.send(obj, { target: targetPeerId }).catch(() => {});
          }
          return;
        }
        for (const pid of this.guests.keys()) {
          if (pid === excludePeerId) continue;
          this.act.ev.send(obj, { target: pid }).catch(() => {});
        }
      });
    } else if (this.role === 'guest' && this._hostPeerId) {
      this._trackTx(obj);
      this.act.ev.send(obj, { target: this._hostPeerId }).catch(() => {});
    }
  }

  async disconnect() {
    this._connectEpoch++;
    this._clearTimers();
    const prevRoom = this.room;
    this.room = null;
    this.act = null;
    this.role = null;
    this.roomCode = '';
    this.selfId = 'local';
    this._hostPeerId = '';
    this.guests.clear();
    this.connected = false;
    this.rttMs = null;
    this.remoteRttMs = null;
    this.natType = '';
    this.remoteNat = '';
    this.simExtraPingMs = 0;
    this._hostSimPingMs = 0;
    this.txRate = 0;
    this.rxRate = 0;
    this.txKbps = 0;
    this.rxKbps = 0;
    this.totalBytes = 0;
    this._txCountWindow = 0;
    this._rxCountWindow = 0;
    this._txBytesAppWindow = 0;
    this._rxBytesAppWindow = 0;
    this._totalAppBytes = 0;
    this._prevWireSent = 0;
    this._prevWireRecv = 0;
    this._prevWireAt = 0;
    this._hasWireStats = false;
    this._sawSignalingPeer = false;
    this._iceFailed = false;
    this._connectedPeers.clear();
    this._wiredPeers.clear();
    if (prevRoom) {
      try {
        await prevRoom.leave();
      } catch {}
    }
    setRoomInUrl('');
    this._emitStatus('offline', 'Offline');
  }
}
