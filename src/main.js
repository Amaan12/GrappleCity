import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import './styles.css';
import { createDefaultConfig, BOT_PALETTE, KINETIC_SOUNDS, MELEE_SOUNDS, KILL_SOUNDS, PLAYER_PALETTE } from './config.js';
import { CityGenerator } from './city/CityGenerator.js';
import { Atmosphere } from './world/Atmosphere.js';
import { GrapplerAI, buildSplineSampler } from './grappling/GrapplerAI.js';
import { DebugGizmos } from './grappling/DebugGizmos.js';
import { GridNavGraph } from './nav/GridNavGraph.js';
import { ProjectileSystem } from './combat/ProjectileSystem.js';
import { PlayerController } from './player/PlayerController.js';
import { ControlPanel } from './ui/ControlPanel.js';
import { SoundManager } from './audio/SoundManager.js';
import { ContrastSampler } from './ui/ContrastSampler.js';
import {
  P2PNetwork,
  WS_RELAY_CMD,
  buildInviteUrl,
  getLaunchParamsFromUrl,
  getSavedIceJson,
  saveIceJson,
  getForceTurnRelay,
  setForceTurnRelay,
  getSavedCallsign,
  saveCallsign,
  sanitizeRoomCode,
} from './net/net.js';
import { RemotePlayer } from './net/RemotePlayer.js';
import { ServerPlayer } from './physics/playerPhysics.js';

const config = createDefaultConfig();

// --- Renderer ---
const canvas = document.getElementById('scene-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.outputColorSpace = THREE.SRGBColorSpace;

// --- Scene & Camera ---
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 2200);
const OVERVIEW_CAM_POS = new THREE.Vector3(240, 195, 255);
const OVERVIEW_TARGET = new THREE.Vector3(0, 52, 0);
camera.position.copy(OVERVIEW_CAM_POS);

// --- HDR Post-Processing (Selective Bloom + ACES Filmic Output) ---
const composerTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
  type: THREE.HalfFloatType,
  samples: 4,
});
const composer = new EffectComposer(renderer, composerTarget);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.22,
  0.48,
  0.94
);
const outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(outputPass);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.target.copy(OVERVIEW_TARGET);
controls.minDistance = 8;
controls.maxDistance = 680;
controls.maxPolarAngle = Math.PI * 0.495;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.38;
controls.enabled = false;
controls.update();

let camTransitionTimer = 0;
let lastBotPosForFollow = null;
controls.addEventListener('start', () => {
  camTransitionTimer = 0;
});

// --- Subsystems ---
const atmosphere = new Atmosphere(scene, renderer);
const cityGen = new CityGenerator(scene);
const navGraph = new GridNavGraph();
const projectiles = new ProjectileSystem(scene);
const gizmos = new DebugGizmos(scene);
const sound = new SoundManager();
const contrastSampler = new ContrastSampler(canvas);
const player = new PlayerController(scene, camera, canvas, config);

const unlockAudio = () => sound.unlock();
window.addEventListener('pointerdown', unlockAudio, { once: true });
window.addEventListener('keydown', unlockAudio, { once: true });
player.onWeaponSwitchSound = () => sound.play('switch', { gain: 0.45, pitchJitter: 0.06 });

/** @type {GrapplerAI[]} */
let bots = [];
let splineSampler = null;

/** @type {Map<string, RemotePlayer>} */
const remotePlayers = new Map();
let remotePlayersList = [];
let nextColorIdx = 0;

/** @type {Map<string, ServerPlayer>} Authoritative Host-side simulation for every Guest! */
const serverPlayers = new Map();
let serverPlayersList = [];
function rebuildServerPlayersList() {
  serverPlayersList = Array.from(serverPlayers.values());
}

/** Guest Client-Side Prediction input buffer */
let inputSeq = 0;
const pendingInputs = [];
let queuedJumpToSend = false;
let inputSendAccum = 0;
let lastGrappleActiveSent = false;

function rebuildRemoteList() {
  remotePlayersList = Array.from(remotePlayers.values());
}

function getOrCreateRemote(id, name = 'PLAYER', colorIdx = null) {
  if (!id || id === net.selfId) return null;
  let rp = remotePlayers.get(id);
  if (!rp) {
    const idx = colorIdx !== null ? colorIdx : nextColorIdx++;
    rp = new RemotePlayer(scene, id, name, idx);
    remotePlayers.set(id, rp);
    rebuildRemoteList();
  } else if (name) {
    rp.setName(name);
  }
  return rp;
}

function removeRemote(id) {
  const rp = remotePlayers.get(id);
  if (rp) {
    rp.dispose();
    remotePlayers.delete(id);
    rebuildRemoteList();
  }
  if (serverPlayers.delete(id)) {
    rebuildServerPlayersList();
  }
}

function clearAllRemotes() {
  for (const rp of remotePlayers.values()) rp.dispose();
  remotePlayers.clear();
  remotePlayersList = [];
  serverPlayers.clear();
  serverPlayersList = [];
  nextColorIdx = 0;
}

// --- UI State & Refs ---
let inMainMenu = true;
let settingsOpenInGame = false;
let playMode = 'solo'; // 'solo' | 'mp'

const mainMenu = document.getElementById('main-menu');
const hud = document.getElementById('hud');
const hudFps = document.getElementById('hud-fps');
const hudNetPill = document.getElementById('hud-net-pill');
const killFeedEl = document.getElementById('kill-feed');
const hudTopRight = document.getElementById('hud-top-right');
const crosshair = document.getElementById('crosshair');
const chHit = document.getElementById('ch-hit');
const damageFlash = document.getElementById('damage-flash');

const brandModeTag = document.getElementById('brand-mode-tag');
const statFps = document.getElementById('stat-fps');
const statAlive = document.getElementById('stat-alive');
const statBots = document.getElementById('stat-bots');
const statKills = document.getElementById('stat-kills');

const playerHud = document.getElementById('player-hud');
const playerHpVal = document.getElementById('player-hp-val');
const playerHpFill = document.getElementById('player-hp-fill');
const playerRespawnMsg = document.getElementById('player-respawn-msg');
const activeWeaponLabel = document.getElementById('active-weapon-label');
const weaponSwitchRow = document.getElementById('weapon-switch-row');
const btnWepRifle = document.getElementById('btn-wep-rifle');
const btnWepSniper = document.getElementById('btn-wep-sniper');

const btnPlay = document.getElementById('btn-play');
const btnOpenSettings = document.getElementById('btn-open-settings');
const btnHudSettings = document.getElementById('btn-hud-settings');
const btnHudMenu = document.getElementById('btn-hud-menu');
const menuSniperRail = document.getElementById('menu-sniper-rail');
const menuSniperKinetic = document.getElementById('menu-sniper-kinetic');

// Main Menu 2-mode + Multiplayer DOM refs
const menuModeSolo = document.getElementById('menu-mode-solo');
const menuModeMp = document.getElementById('menu-mode-mp');
const soloLobbyBox = document.getElementById('solo-lobby-box');
const mpLobbyBox = document.getElementById('mp-lobby-box');
const soloBotSlider = document.getElementById('solo-bot-count-slider');
const soloBotVal = document.getElementById('solo-bot-count-val');
const mpBotSlider = document.getElementById('mp-bot-count-slider');
const mpBotVal = document.getElementById('mp-bot-count-val');
const mpBotRow = document.getElementById('mp-bot-row');

const netStatusBadge = document.getElementById('net-status-badge');
const iceBtn = document.getElementById('ice-btn');
const iceDrawer = document.getElementById('ice-drawer');
const iceTextarea = document.getElementById('ice-textarea');
const iceMsg = document.getElementById('ice-msg');
const iceSaveBtn = document.getElementById('ice-save-btn');
const callsignInput = document.getElementById('callsign-input');
const relaySelect = document.getElementById('relay-select');
const wsRelayBox = document.getElementById('ws-relay-box');
const copyWsCmdBtn = document.getElementById('copy-ws-cmd-btn');
const wsCmdText = document.getElementById('ws-cmd-text');
const wsUrlInput = document.getElementById('ws-url-input');
const forceTurnRow = document.getElementById('force-turn-row');
const forceTurnToggle = document.getElementById('force-turn-toggle');
const pingSimRow = document.getElementById('ping-sim-row');
const pingSimSlider = document.getElementById('ping-sim-slider');
const pingSimVal = document.getElementById('ping-sim-val');
const lobbyControls = document.getElementById('lobby-controls');
const hostRoomBtn = document.getElementById('host-room-btn');
const roomCodeInput = document.getElementById('room-code-input');
const joinRoomBtn = document.getElementById('join-room-btn');
const roomActiveBox = document.getElementById('room-active-box');
const roomCodeDisplay = document.getElementById('room-code-display');
const copyCodeBtn = document.getElementById('copy-code-btn');
const sidebarNat = document.getElementById('sidebar-nat');
const sidebarPing = document.getElementById('sidebar-ping');
const sidebarRate = document.getElementById('sidebar-rate');
const sidebarBw = document.getElementById('sidebar-bw');
const sidebarTotalBw = document.getElementById('sidebar-total-bw');
const playerPingList = document.getElementById('player-ping-list');
const leaveRoomBtn = document.getElementById('leave-room-btn');

const netBanner = document.getElementById('net-banner');
const netBannerMsg = document.getElementById('net-banner-msg');
const netBannerRetry = document.getElementById('net-banner-retry');
const netBannerSolo = document.getElementById('net-banner-solo');
const netBannerHost = document.getElementById('net-banner-host');

// --- Helper: Multiplayer role checks ---
const isMP = () => playMode === 'mp' && net.role !== null;
const isHost = () => playMode === 'mp' && net.role === 'host';
const isGuest = () => playMode === 'mp' && net.role === 'guest';

let hitMarkerTimer = 0;
let damageFlashTimer = 0;
let lastCitySig = '';
let pendingBroadcastTimer = null;
let poseSeq = 0;
let snapSeq = 0;
let lastSnapSeq = -1;
let hitSeqCounter = 0;
const pendingBotHits = new Map(); // hitSeq -> { botIdx, predictedKilled }
const predictedRemoteKills = new Set(); // victimId recently predicted dead by us

function getCitySignature(c) {
  return [
    c.gridWidth, c.gridDepth, c.buildingWidth, c.buildingDepth,
    c.minHeight, c.maxHeight, c.streetGapX, c.streetGapZ,
    c.seed, c.showProps ? 1 : 0, c.structured ? 1 : 0,
  ].join(':');
}

function getCallsign() {
  const val = (callsignInput.value || getSavedCallsign() || 'PLAYER').trim().toUpperCase().slice(0, 12);
  return val || 'PLAYER';
}

function pushKillFeed(text, kind = 'normal') {
  const el = document.createElement('div');
  el.className = 'kill-feed-item' + (kind === 'self' ? ' kill-self' : kind === 'victim' ? ' kill-victim' : '');
  el.textContent = text;
  killFeedEl.appendChild(el);
  while (killFeedEl.children.length > 5) {
    killFeedEl.removeChild(killFeedEl.firstChild);
  }
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s ease';
    setTimeout(() => el.remove(), 320);
  }, 3800);
}

function flashHitMarker(isKill = false) {
  hitMarkerTimer = isKill ? 0.24 : 0.14;
  chHit.classList.toggle('kill', isKill);
  chHit.classList.add('active');
}

function flashDamage() {
  damageFlashTimer = 0.22;
  damageFlash.classList.add('active');
}

function syncBotCountSliders() {
  const count = Math.max(0, Math.min(24, Math.round(config.sim.botCount)));
  config.sim.botCount = count;
  soloBotSlider.value = String(count);
  soloBotVal.textContent = String(count);
  mpBotSlider.value = String(count);
  mpBotVal.textContent = String(count);
}

function syncGuestLocks() {
  const locked = isGuest();
  panel.setGuestLocked(locked);
  mpBotRow.classList.toggle('guest-locked', locked);
  pingSimRow.classList.toggle('guest-locked', locked);
}

function updateLoadoutUI() {
  const sniper = config.player.selectedSniper || 'rail';
  menuSniperRail.classList.toggle('active', sniper === 'rail');
  menuSniperKinetic.classList.toggle('active', sniper === 'kinetic');

  if (!config.player.enableRifle && config.player.weapon === 'rifle') {
    config.player.weapon = sniper;
  }
  const active = config.player.weapon;
  activeWeaponLabel.textContent =
    active === 'rifle' ? 'RIFLE' : active === 'kinetic' ? 'KINETIC' : 'RAIL';

  crosshair.classList.toggle('rifle', active === 'rifle');
  crosshair.classList.toggle('kinetic', active === 'kinetic');

  weaponSwitchRow.classList.toggle('hidden', !config.player.enableRifle);
  btnWepRifle.classList.toggle('active', active === 'rifle');
  btnWepSniper.classList.toggle('active', active !== 'rifle');
  btnWepSniper.textContent = `2 ${sniper.toUpperCase()}`;
}

function setMenuOpen(open) {
  inMainMenu = open;
  if (open) {
    settingsOpenInGame = false;
  }
  mainMenu.classList.toggle('hidden', !open);
  hud.classList.toggle('hidden', open);

  const isChase = config.sim.mode === 'chase';
  crosshair.classList.toggle('hidden', open || !isChase || settingsOpenInGame);
  playerHud.classList.toggle('hidden', open || !isChase);
  hudNetPill.classList.toggle('hidden', open || playMode !== 'mp');

  if (open) {
    controls.enabled = false;
    controls.autoRotate = true;
    if (document.pointerLockElement === canvas) {
      document.exitPointerLock();
    }
  } else {
    panel.setCollapsed(true);
    settingsOpenInGame = false;
    controls.enabled = !isChase;
    if (isChase) {
      player.requestPointerLock();
    } else {
      controls.autoRotate = config.sim.cameraMode === 'overview' && config.sim.autoOrbit;
    }
  }
}

function toggleSettingsInGame(forceState = null) {
  const shouldOpen = forceState !== null ? forceState : panel.isCollapsed();
  if (inMainMenu) {
    panel.setCollapsed(!shouldOpen);
    return;
  }
  const isChase = config.sim.mode === 'chase';
  settingsOpenInGame = shouldOpen;
  panel.setCollapsed(!shouldOpen);
  crosshair.classList.toggle('hidden', !isChase || shouldOpen);

  if (shouldOpen) {
    if (document.pointerLockElement === canvas) {
      document.exitPointerLock();
    }
    controls.enabled = false;
  } else {
    if (isChase) {
      player.requestPointerLock();
    } else {
      controls.enabled = true;
    }
  }
}

player.onLockChange = (locked) => {
  // Never pop open the Main Menu on pointer-lock loss / tab switch — only open when user clicks MENU!
  if (!locked) return;
};

player.onWeaponChange = () => updateLoadoutUI();

function selectSniper(id) {
  player.setSelectedSniper(id);
  updateLoadoutUI();
  panel.render();
}

menuSniperRail.addEventListener('click', () => selectSniper('rail'));
menuSniperKinetic.addEventListener('click', () => selectSniper('kinetic'));
btnWepRifle.addEventListener('click', () => player.setWeapon('rifle'));
btnWepSniper.addEventListener('click', () => player.setWeapon(config.player.selectedSniper || 'rail'));

canvas.addEventListener('mousedown', () => {
  // Clicking the canvas in-game smoothly re-locks pointer after switching back from another tab
  if (!inMainMenu && !settingsOpenInGame && config.sim.mode === 'chase' && document.pointerLockElement !== canvas) {
    sound.unlock();
    player.requestPointerLock();
  }
});

btnPlay.addEventListener('click', () => {
  sound.unlock();
  setMenuOpen(false);
});
btnOpenSettings.addEventListener('click', () => {
  sound.unlock();
  panel.setCollapsed(false);
});
btnHudSettings.addEventListener('click', () => toggleSettingsInGame());
btnHudMenu.addEventListener('click', () => setMenuOpen(true));

// --- Audio Helpers ---
function playKineticShot() {
  const id = config.player.kineticSound || 'fps';
  const entry = KINETIC_SOUNDS.find((k) => k.id === id) || KINETIC_SOUNDS[0];
  sound.play(`kinetic_${entry.id}`, { gain: entry.gain, rate: 1.0, pitchJitter: 0.065 });
}

function playMeleeSlash() {
  const id = config.player.swordSound || 'metal';
  const entry = MELEE_SOUNDS.find((m) => m.id === id) || MELEE_SOUNDS[0];
  sound.play(`melee_${entry.id}`, {
    gain: entry.gain,
    rate: entry.rate,
    pitchJitter: 0.08,
    maxDuration: entry.maxDuration,
  });
}

function playKillSound() {
  const id = config.audio.killSound || 'shatter';
  const entry = KILL_SOUNDS.find((k) => k.id === id) || KILL_SOUNDS[0];
  sound.play(`kill_${entry.id}`, {
    gain: entry.gain,
    rate: 1.0,
    pitchJitter: 0.085,
    maxDuration: entry.maxDuration,
  });
}

// --- Shared Settings Collection & Broadcast (Host -> Guests) ---
function collectSharedSettings() {
  return {
    city: { ...config.city },
    sim: {
      mode: config.sim.mode,
      botCount: config.sim.botCount,
      splinePattern: config.sim.splinePattern,
      splineHeight: config.sim.splineHeight,
      loopSpline: config.sim.loopSpline,
      timeScale: config.sim.timeScale,
    },
    player: {
      maxHp: config.player.maxHp,
      regenEnabled: config.player.regenEnabled,
      regenDelay: config.player.regenDelay,
      regenAmount: config.player.regenAmount,
      regenInterval: config.player.regenInterval,
      moveSpeed: config.player.moveSpeed,
      airControl: config.player.airControl,
      accelMult: config.player.accelMult,
      grappleSwingBoost: config.player.grappleSwingBoost,
      jumpSpeed: config.player.jumpSpeed,
      grappleRange: config.player.grappleRange,
      springForce: config.player.springForce,
      damperValue: config.player.damperValue,
      massScaleValue: config.player.massScaleValue,
      maxDistanceRatio: config.player.maxDistanceRatio,
      minDistanceRatio: config.player.minDistanceRatio,
      fireCooldown: config.player.fireCooldown,
      projectileSpeed: config.player.projectileSpeed,
      damage: config.player.damage,
      knockback: config.player.knockback,
      enableRifle: config.player.enableRifle,
      rifleSpreadDeg: config.player.rifleSpreadDeg,
      railCooldown: config.player.railCooldown,
      railDamage: config.player.railDamage,
      railOneShot: config.player.railOneShot,
      railKnockback: config.player.railKnockback,
      railRange: config.player.railRange,
      kineticCooldown: config.player.kineticCooldown,
      kineticDamage: config.player.kineticDamage,
      kineticKnockback: config.player.kineticKnockback,
      kineticRange: config.player.kineticRange,
      swordRange: config.player.swordRange,
      swordDamage: config.player.swordDamage,
      swordKnockback: config.player.swordKnockback,
      swordCooldown: config.player.swordCooldown,
      swordLunge: config.player.swordLunge,
      respawnDelay: config.player.respawnDelay,
    },
    ai: { ...config.ai },
    query: { ...config.query },
    physics: { ...config.physics },
    rope: { ...config.rope },
  };
}

function applySharedSettings(shared, fromNetwork = false) {
  if (!shared) return;
  const prevCitySig = lastCitySig;
  const prevAtmo = config.city.atmosphere;
  const prevMode = config.sim.mode;

  if (shared.city) Object.assign(config.city, shared.city);
  if (shared.sim) Object.assign(config.sim, shared.sim);
  if (shared.player) Object.assign(config.player, shared.player);
  if (shared.ai) Object.assign(config.ai, shared.ai);
  if (shared.query) Object.assign(config.query, shared.query);
  if (shared.physics) Object.assign(config.physics, shared.physics);
  if (shared.rope) Object.assign(config.rope, shared.rope);

  if (config.city.atmosphere !== prevAtmo) {
    atmosphere.apply(config.city.atmosphere);
    cityGen.materials.setAtmosphere(config.city.atmosphere);
    player.setAtmosphere(config.city.atmosphere);
  }
  const newCitySig = getCitySignature(config.city);
  if (newCitySig !== prevCitySig) {
    rebuildCity(false);
  }
  if (config.sim.mode !== prevMode) {
    applyMode(false);
  }

  syncBotCountSliders();
  syncBotCount();
  updateLoadoutUI();
  panel.render();

  if (fromNetwork && !inMainMenu && config.sim.mode === 'chase') {
    crosshair.classList.toggle('hidden', settingsOpenInGame);
    playerHud.classList.remove('hidden');
  }
}

function scheduleBroadcastSettings(immediate = false) {
  if (!isHost()) return;
  if (pendingBroadcastTimer) {
    clearTimeout(pendingBroadcastTimer);
    pendingBroadcastTimer = null;
  }
  const send = () => {
    net.sendReliable({ t: 'settings', cfg: collectSharedSettings() });
  };
  if (immediate) send();
  else pendingBroadcastTimer = setTimeout(send, 80);
}

// --- Networking Setup (RealTableTennis WebRTC + Local WS Relay) ---
const net = new P2PNetwork({
  onStatus: (status) => updateNetStatus(status),
  onPing: (ms) => {
    sidebarPing.textContent = `${ms} ms`;
    renderHudNetPill();
    renderPlayerPings();
  },
  onTrafficRate: (stats) => updateTrafficRate(stats),
  onRemotePose: (pkt, peerId) => {
    if (!peerId || peerId === net.selfId) return;
    const rp = getOrCreateRemote(peerId, pkt.n || 'PLAYER');
    const halfRttSec = Math.min(0.12, ((net.rttMs || 0) * 0.5) / 1000);
    if (rp) rp.applyPose(pkt, config.player.maxHp, halfRttSec, config.player);
  },
  onClientInput: (pkt, peerId) => {
    if (!isHost() || !peerId) return;
    let sp = serverPlayers.get(peerId);
    if (!sp) {
      sp = new ServerPlayer(peerId, pkt.n || 'PLAYER', nextColorIdx);
      sp.spawn(navGraph, serverPlayers.size + 1, config.player.maxHp);
      serverPlayers.set(peerId, sp);
      rebuildServerPlayersList();
      getOrCreateRemote(peerId, sp.name);
    }
    sp.applyClientInput(pkt);
  },
  onSnapshot: (snap) => {
    if (!isGuest() || !snap) return;
    if (snap.seq !== undefined) {
      if (snap.seq <= lastSnapSeq && lastSnapSeq - snap.seq < 1000) return;
      lastSnapSeq = snap.seq;
    }
    const halfRttSec = Math.min(0.12, ((net.rttMs || 0) * 0.5) / 1000);

    // 1. Authoritative players array (both our own CSP reconciliation & other players!)
    if (Array.isArray(snap.players)) {
      const seen = new Set();
      for (let i = 0; i < snap.players.length; i++) {
        const t = snap.players[i];
        if (!t || !t[0]) continue;
        const pid = t[0];
        if (pid === net.selfId) {
          // Reconcile OUR predicted player against Host authority + replay unacked inputs!
          if (!inMainMenu && config.sim.mode === 'chase') {
            player.applyAuthoritativeState(t, pendingInputs, cityGen.buildingColliders, FIXED_DT, config);
          }
          continue;
        }
        seen.add(pid);
        const rp = getOrCreateRemote(pid, t[1] || 'PLAYER');
        if (rp) {
          rp.applyPose(
            {
              n: t[1],
              px: t[2],
              py: t[3],
              pz: t[4],
              vx: t[5],
              vy: t[6],
              vz: t[7],
              y: t[8],
              p: t[9],
              hp: t[13],
              a: t[14],
              k: t[15],
              d: t[16],
              g: t[17],
              gx: t[18],
              gy: t[19],
              gz: t[20],
              gi: t[21],
              w: t[22],
            },
            config.player.maxHp,
            halfRttSec,
            config.player
          );
        }
      }
      // Remove any stale remote players no longer in Host's authoritative list
      for (const pid of Array.from(remotePlayers.keys())) {
        if (!seen.has(pid)) removeRemote(pid);
      }
    }

    // 2. Authoritative bots array
    if (Array.isArray(snap.bots)) {
      if (bots.length !== snap.bots.length) {
        config.sim.botCount = snap.bots.length;
        syncBotCountSliders();
        syncBotCount();
      }
      for (let i = 0; i < snap.bots.length; i++) {
        if (bots[i]) bots[i].applyNetState(snap.bots[i], config.ai.maxHp, config.physics, halfRttSec);
      }
    }
  },
  onGuestHello: (peerId, data) => {
    const colorIdx = nextColorIdx++;
    const sp = new ServerPlayer(peerId, data.name || 'PLAYER', colorIdx);
    sp.spawn(navGraph, serverPlayers.size + 1, config.player.maxHp);
    serverPlayers.set(peerId, sp);
    rebuildServerPlayersList();
    const rp = getOrCreateRemote(peerId, sp.name, colorIdx);
    if (rp) rp.applyFromServerPlayer(sp, config.player.maxHp);
    pushKillFeed(`${sp.name} JOINED`);
    renderPlayerPings();
    return {
      hostName: getCallsign(),
      cfg: collectSharedSettings(),
      roster: buildRoster(),
      spawn: [sp.position.x, sp.position.y, sp.position.z],
    };
  },
  onGuestLeave: (peerId, entry) => {
    removeRemote(peerId);
    pushKillFeed(`${entry?.name || 'PLAYER'} LEFT`);
    renderPlayerPings();
    net.sendReliable({ t: 'roster', list: buildRoster() });
  },
  onWelcome: (data) => {
    if (data.cfg) applySharedSettings(data.cfg, true);
    if (data.roster) applyRoster(data.roster);
    if (Array.isArray(data.spawn)) {
      player.position.set(data.spawn[0], data.spawn[1], data.spawn[2]);
      player.prevPosition.copy(player.position);
      player.renderPosition.copy(player.position);
      player.velocity.set(0, 0, 0);
      pendingInputs.length = 0;
    }
    getOrCreateRemote('host', data.hostName || 'HOST', 0);
    syncGuestLocks();
    renderPlayerPings();
    pushKillFeed(`JOINED ${net.roomCode}`);
  },
  onConnected: (role, info) => {
    syncGuestLocks();
    renderPlayerPings();
    renderHudNetPill();
    if (role === 'host') {
      net.sendReliable({ t: 'roster', list: buildRoster() });
    } else {
      hideNetBanner();
      pushKillFeed(`CONNECTED TO ${info?.hostName || 'HOST'}`);
    }
  },
  onDisconnected: (reason) => {
    renderPlayerPings();
    renderHudNetPill();
    if (isGuest()) {
      showNetBanner(`${reason || 'Disconnected from host'}.`, false);
    }
  },
  onReliableMessage: (msg, fromPeerId) => handleNetEvent(msg, fromPeerId),
});

function buildRoster() {
  const list = [
    {
      id: 'host',
      name: getCallsign(),
      isHost: true,
      kills: player.kills,
      deaths: player.deaths,
      rttMs: 0,
      nat: net.natType || 'Host',
    },
  ];
  for (const [pid, g] of net.guests.entries()) {
    const rp = remotePlayers.get(pid);
    list.push({
      id: pid,
      name: g.name,
      isHost: false,
      kills: rp ? rp.kills : 0,
      deaths: rp ? rp.deaths : 0,
      rttMs: g.rttMs,
      nat: g.natType || 'P2P',
    });
  }
  return list;
}

function applyRoster(list) {
  if (!Array.isArray(list)) return;
  const keep = new Set();
  list.forEach((entry, idx) => {
    if (!entry || entry.id === net.selfId) return;
    keep.add(entry.id);
    const rp = getOrCreateRemote(entry.id, entry.name, idx);
    if (rp) {
      rp.kills = entry.kills || 0;
      rp.deaths = entry.deaths || 0;
    }
  });
  for (const pid of Array.from(remotePlayers.keys())) {
    if (!keep.has(pid)) removeRemote(pid);
  }
  renderPlayerPings();
}

function handleNetEvent(msg, fromPeerId) {
  if (!msg || !msg.t) return;

  if (msg.t === 'settings' && isGuest()) {
    applySharedSettings(msg.cfg, true);
    return;
  }

  if (msg.t === 'roster' && isGuest()) {
    applyRoster(msg.list);
    return;
  }

  if (msg.t === 'resetMatch' && isGuest()) {
    resetMatch(false);
    pushKillFeed('HOST RESET MATCH');
    return;
  }

  if (msg.t === 'shot') {
    const originId = msg.fromId || fromPeerId;
    if (isHost() && fromPeerId !== 'host') {
      net.sendReliable({ ...msg, fromId: originId }, null, fromPeerId);
    }
    if (originId === net.selfId) return;
    const dist = camera.position.distanceTo(new THREE.Vector3(msg.start[0], msg.start[1], msg.start[2]));
    const volScale = Math.max(0.12, Math.min(1, 1 - dist / 220));
    if (msg.w === 'rail') {
      projectiles.spawnTracer(
        new THREE.Vector3(...msg.start),
        new THREE.Vector3(...msg.end),
        msg.color || PLAYER_PALETTE.projectile,
        0.36
      );
      if (!inMainMenu) sound.play('rail', { gain: 0.42 * volScale, pitchJitter: 0.065, maxDuration: 0.72 });
    } else if (msg.w === 'kinetic') {
      projectiles.spawnKineticTracer(new THREE.Vector3(...msg.start), new THREE.Vector3(...msg.end), 0.44);
      if (!inMainMenu) {
        const entry = KINETIC_SOUNDS.find((k) => k.id === (config.player.kineticSound || 'fps')) || KINETIC_SOUNDS[0];
        sound.play(`kinetic_${entry.id}`, { gain: entry.gain * 0.75 * volScale, rate: 1.0, pitchJitter: 0.065 });
      }
    } else if (msg.w === 'rifle') {
      projectiles.fire({
        origin: new THREE.Vector3(...msg.start),
        direction: new THREE.Vector3(...msg.dir),
        speed: config.player.projectileSpeed,
        damage: 0,
        knockback: 0,
        colorHex: msg.color || PLAYER_PALETTE.projectile,
        owner: 'player',
        isBolt: true,
        isRemoteVisual: true,
      });
      if (!inMainMenu) sound.play('rifle', { gain: 0.25 * volScale, pitchJitter: 0.08, maxDuration: 0.35 });
    }
    return;
  }

  if (msg.t === 'sword') {
    const originId = msg.fromId || fromPeerId;
    if (isHost() && fromPeerId !== 'host') {
      net.sendReliable({ ...msg, fromId: originId }, null, fromPeerId);
    }
    if (originId === net.selfId) return;
    const rp = remotePlayers.get(originId);
    if (rp) {
      rp.triggerSwordSlash(
        { x: msg.pos[0], y: msg.pos[1], z: msg.pos[2] },
        { x: msg.dir[0], y: msg.dir[1], z: msg.dir[2] }
      );
    }
    if (!inMainMenu) {
      const dist = camera.position.distanceTo(new THREE.Vector3(...msg.pos));
      if (dist < 60) playMeleeSlash();
    }
    return;
  }

  if (msg.t === 'botShot' && isGuest()) {
    projectiles.fire({
      origin: new THREE.Vector3(...msg.origin),
      direction: new THREE.Vector3(...msg.dir),
      speed: msg.speed,
      damage: 0,
      knockback: 0,
      colorHex: msg.color,
      owner: msg.botIdx,
      isRemoteVisual: true,
    });
    if (!inMainMenu) {
      const dist = camera.position.distanceTo(new THREE.Vector3(...msg.origin));
      const vol = Math.max(0.04, Math.min(0.28, (1 - dist / 100) * 0.3));
      sound.play('botShot', { gain: vol, rate: 0.92, pitchJitter: 0.08, maxDuration: 0.3 });
    }
    return;
  }

  if (msg.t === 'botSword' && isGuest()) {
    const bot = bots[msg.botIdx];
    if (bot) {
      bot.triggerRemoteSword(
        { x: msg.pos[0], y: msg.pos[1], z: msg.pos[2] },
        { x: msg.dir[0], y: msg.dir[1], z: msg.dir[2] }
      );
    }
    return;
  }

  if (msg.t === 'hitBot' && isHost()) {
    const bot = bots[msg.botIdx];
    if (!bot) return;
    if (!bot.alive) {
      net.sendReliable({ t: 'hitConfirm', hitSeq: msg.hitSeq, botIdx: msg.botIdx, killed: false, alreadyDead: true, botHp: 0 }, fromPeerId);
      return;
    }
    const killed = bot.takeDamage(msg.dmg, new THREE.Vector3(...msg.dir), msg.kb);
    bot.lastAppliedHitSeq = msg.hitSeq || 0;
    if (killed) bot.respawnTimer = config.ai.respawnDelay;
    net.sendReliable({ t: 'hitConfirm', hitSeq: msg.hitSeq, botIdx: msg.botIdx, killed, botHp: Math.ceil(bot.hp) }, fromPeerId);
    return;
  }

  if (msg.t === 'hitConfirm') {
    const pending = msg.hitSeq !== undefined ? pendingBotHits.get(msg.hitSeq) : null;
    if (pending) {
      pendingBotHits.delete(msg.hitSeq);
      // Reconcile optimistic kill count only if Host disagreed!
      if (pending.predictedKilled && !msg.killed) {
        player.kills = Math.max(0, player.kills - 1);
      } else if (!pending.predictedKilled && msg.killed) {
        player.kills++;
        flashHitMarker(true);
        player.addShake(0.22);
        playKillSound();
      }
      const bot = bots[msg.botIdx];
      if (bot && typeof msg.botHp === 'number' && msg.botHp > 0 && !msg.killed) {
        bot.hp = Math.min(config.ai.maxHp, msg.botHp);
        bot.alive = true;
        bot.root.visible = true;
        bot.predictedHitUntil = 0;
      }
    } else {
      flashHitMarker(msg.killed);
      if (msg.killed) {
        player.kills++;
        player.addShake(0.22);
        playKillSound();
      } else {
        sound.play('hit', { gain: 0.5, pitchJitter: 0.08, maxDuration: 0.25 });
      }
    }
    return;
  }

  if (msg.t === 'damagePlayer') {
    const dirVec = new THREE.Vector3(...msg.dir);
    const attackerId = msg.attackerId || fromPeerId || 'bot';
    // Host is 100% AUTHORITATIVE for all damage, knockback, kills & deaths!
    if (isHost() && msg.targetId && msg.targetId !== 'host') {
      const targetSp = serverPlayers.get(msg.targetId);
      if (!targetSp || !targetSp.alive) return;
      const died = targetSp.takeDamage(msg.dmg, dirVec, msg.kb, config.player.respawnDelay);
      if (died) {
        let killerName = 'BOT';
        if (attackerId === 'host') {
          player.kills++;
          killerName = getCallsign();
          flashHitMarker(true);
          player.addShake(0.28);
          playKillSound();
          pushKillFeed(`YOU ✕ ${targetSp.name}`, 'self');
        } else if (serverPlayers.has(attackerId)) {
          const atk = serverPlayers.get(attackerId);
          atk.kills++;
          killerName = atk.name;
          pushKillFeed(`${killerName} ✕ ${targetSp.name}`);
        }
        const ev = {
          t: 'playerKilled',
          victimId: targetSp.id,
          victimName: targetSp.name,
          killerId: attackerId,
          killerName,
        };
        net.sendReliable(ev);
        net.sendReliable({ t: 'roster', list: buildRoster() });
      }
      return;
    }
    if (msg.alreadyApplied && isGuest()) {
      // Host already applied authoritative damage & knockback to ServerPlayer — just play local hit feel!
      flashDamage();
      sound.play('hurt', { gain: 0.68, pitchJitter: 0.075, maxDuration: 0.45 });
      return;
    }
    if (!player.alive) return;
    const died = player.takeDamage(msg.dmg, dirVec, msg.kb);
    flashDamage();
    sound.play('hurt', { gain: 0.68, pitchJitter: 0.075, maxDuration: 0.45 });
    if (died) {
      const killerId = attackerId;
      const killerName =
        killerId === 'bot'
          ? 'BOT'
          : killerId === 'host'
            ? (remotePlayers.get('host')?.name || 'HOST')
            : (remotePlayers.get(killerId)?.name || 'PLAYER');
      const ev = {
        t: 'playerKilled',
        victimId: net.selfId,
        victimName: getCallsign(),
        killerId,
        killerName,
      };
      pushKillFeed(`${killerName} ✕ ${getCallsign()}`, 'victim');
      net.sendReliable(ev);
    }
    return;
  }

  if (msg.t === 'playerKilled') {
    if (isHost() && fromPeerId !== 'host') {
      net.sendReliable(msg, null, fromPeerId);
    }
    if (msg.killerId === net.selfId) {
      const alreadyPredicted = predictedRemoteKills.delete(msg.victimId);
      if (!alreadyPredicted) {
        player.kills++;
        flashHitMarker(true);
        player.addShake(0.28);
        playKillSound();
      }
      pushKillFeed(`YOU ✕ ${msg.victimName}`, 'self');
    } else {
      pushKillFeed(`${msg.killerName} ✕ ${msg.victimName}`);
    }
    if (isHost()) {
      net.sendReliable({ t: 'roster', list: buildRoster() });
    }
    renderPlayerPings();
  }
}

// --- Network UI Helpers ---
function showNetBanner(msg, showRetry = false) {
  netBannerMsg.textContent = msg;
  netBannerRetry.classList.toggle('hidden', !showRetry);
  netBannerHost.classList.toggle('hidden', net.role !== 'guest');
  netBanner.classList.remove('hidden');
}

function hideNetBanner() {
  netBanner.classList.add('hidden');
}

function updateNetStatus(status) {
  const phase = status.phase || 'offline';
  const text = status.text || phase;
  netStatusBadge.textContent = text;
  netStatusBadge.className = 'net-pill';
  hudNetPill.className = 'hud-net-pill';
  if (inMainMenu || playMode !== 'mp') hudNetPill.classList.add('hidden');

  if (phase === 'signaling' || phase === 'joining' || phase === 'hosting') {
    netStatusBadge.classList.add('connecting');
    hudNetPill.classList.add('connecting');
  } else if (phase === 'connected') {
    netStatusBadge.classList.add('connected');
    hudNetPill.classList.add('connected');
    hideNetBanner();
  } else if (phase === 'error' || phase === 'blocked' || phase === 'rejected' || phase === 'disconnected') {
    netStatusBadge.classList.add('error');
    hudNetPill.classList.add('error');
  }
  if (status.natType && sidebarNat) {
    sidebarNat.textContent = `NAT: ${status.natType}`;
  }
  if (phase === 'blocked') {
    showNetBanner(text, net.role === 'guest');
  }
  renderHudNetPill();
}

function updateTrafficRate(stats) {
  const s = stats || {};
  sidebarRate.textContent = `${s.txRate || 0}↑ / ${s.rxRate || 0}↓ pps`;
  sidebarBw.textContent = `${(s.txKbps || 0).toFixed(1)}↑ / ${(s.rxKbps || 0).toFixed(1)}↓ KB/s`;
  const mb = (s.totalBytes || 0) / (1024 * 1024);
  sidebarTotalBw.textContent = `${mb.toFixed(2)} MB`;
  renderHudNetPill();
  renderPlayerPings();
}

function renderHudNetPill() {
  if (playMode !== 'mp') {
    hudNetPill.classList.add('hidden');
    return;
  }
  if (!net.role) {
    hudNetPill.textContent = 'MP · LOBBY';
    return;
  }
  const rttTxt = typeof net.rttMs === 'number' ? `${net.rttMs} ms` : '-- ms';
  const totKbps = ((net.txKbps || 0) + (net.rxKbps || 0)).toFixed(1);
  const nat = net.natType ? ` · ${net.natType}` : '';
  const pCount = net.role === 'host' ? net.guests.size + 1 : remotePlayers.size + 1;
  hudNetPill.textContent = `${net.roomCode} · ${pCount}P · ${rttTxt} · ${totKbps} KB/s${nat}`;
}

function renderPlayerPings() {
  playerPingList.innerHTML = '';
  const myTag = getCallsign();
  const rows = [];

  if (net.role === 'host') {
    rows.push([`★ ${myTag}`, `0 ms (Host) · ${player.kills} K`]);
    for (const [pid, g] of net.guests.entries()) {
      const rp = remotePlayers.get(pid);
      const pingTxt = typeof g.rttMs === 'number' ? `${g.rttMs} ms` : '-- ms';
      rows.push([g.name, `${pingTxt} · ${rp ? rp.kills : 0} K`]);
    }
  } else if (net.role === 'guest') {
    const hostRp = remotePlayers.get('host');
    const rttTxt = typeof net.rttMs === 'number' ? `${net.rttMs} ms` : '-- ms';
    rows.push([`★ ${hostRp?.name || 'HOST'}`, `${rttTxt} · ${hostRp?.kills || 0} K`]);
    rows.push([`${myTag} (You)`, `${rttTxt} · ${player.kills} K`]);
    for (const [pid, rp] of remotePlayers.entries()) {
      if (pid === 'host') continue;
      rows.push([rp.name, `${rp.kills} K`]);
    }
  }

  for (const [label, meta] of rows) {
    const row = document.createElement('div');
    row.className = 'player-ping-row';
    const n = document.createElement('span');
    n.className = 'player-ping-name';
    n.textContent = label;
    const m = document.createElement('span');
    m.className = 'player-ping-meta';
    m.textContent = meta;
    row.append(n, m);
    playerPingList.appendChild(row);
  }
}

// --- Bind Main Menu Mode & WebRTC Controls ---
function setPlayMode(mode) {
  const next = mode === 'mp' ? 'mp' : 'solo';
  if (playMode === next) return;
  if (playMode === 'mp' && next === 'solo') {
    leaveOnlineRoom();
  }
  playMode = next;
  menuModeSolo.classList.toggle('active', playMode === 'solo');
  menuModeMp.classList.toggle('active', playMode === 'mp');
  soloLobbyBox.classList.toggle('hidden', playMode !== 'solo');
  mpLobbyBox.classList.toggle('hidden', playMode !== 'mp');
  hudNetPill.classList.toggle('hidden', inMainMenu || playMode !== 'mp');
  syncGuestLocks();
  renderHudNetPill();
}

menuModeSolo.addEventListener('click', () => setPlayMode('solo'));
menuModeMp.addEventListener('click', () => setPlayMode('mp'));

const onMenuBotSlider = (val) => {
  if (isGuest()) return;
  config.sim.botCount = Math.max(0, Math.min(24, Math.round(Number(val) || 0)));
  syncBotCountSliders();
  syncBotCount();
  panel.render();
  scheduleBroadcastSettings(false);
};
soloBotSlider.addEventListener('input', () => onMenuBotSlider(soloBotSlider.value));
mpBotSlider.addEventListener('input', () => onMenuBotSlider(mpBotSlider.value));

// Callsign persistence
callsignInput.value = getSavedCallsign() || `PILOT${Math.floor(Math.random() * 90 + 10)}`;
callsignInput.addEventListener('input', () => {
  const clean = callsignInput.value.toUpperCase().slice(0, 12);
  callsignInput.value = clean;
  saveCallsign(clean);
  renderPlayerPings();
});

// Relay & Local WS UI
wsCmdText.textContent = WS_RELAY_CMD;
const syncRelayUi = () => {
  const isWs = relaySelect.value === 'ws';
  wsRelayBox.classList.toggle('hidden', !isWs);
  forceTurnRow.classList.toggle('hidden', isWs);
};
relaySelect.addEventListener('change', syncRelayUi);
syncRelayUi();

copyWsCmdBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(WS_RELAY_CMD);
    copyWsCmdBtn.textContent = 'Copied!';
    setTimeout(() => { copyWsCmdBtn.textContent = 'Copy Command'; }, 1600);
  } catch {
    pushKillFeed(WS_RELAY_CMD);
  }
});

// Force TURN Relay toggle
forceTurnToggle.checked = getForceTurnRelay();
forceTurnToggle.addEventListener('change', () => {
  setForceTurnRelay(forceTurnToggle.checked);
});

// Ping Sim (Host)
const syncPingSim = () => {
  const ms = Math.max(0, Math.min(200, Math.round(Number(pingSimSlider.value) || 0)));
  pingSimVal.textContent = `+${ms} ms`;
  net.setSimExtraPing(ms);
};
pingSimSlider.addEventListener('input', syncPingSim);
syncPingSim();

// Custom ICE / TURN Drawer
iceTextarea.value = getSavedIceJson();
iceBtn.addEventListener('click', () => iceDrawer.classList.toggle('hidden'));
iceSaveBtn.addEventListener('click', () => {
  const res = saveIceJson(iceTextarea.value);
  iceMsg.textContent = res.ok
    ? res.mode === 'url'
      ? 'TURN URL saved. Reconnect to apply.'
      : 'ICE saved. Reconnect to apply.'
    : res.error;
});

let pendingPubWsUrl = '';
async function startHost(presetCode = '', pubWs = '') {
  hideNetBanner();
  if (pubWs) pendingPubWsUrl = pubWs;
  const code = await net.hostRoom({
    code: presetCode,
    name: getCallsign(),
    strategy: relaySelect.value,
    wsUrl: wsUrlInput.value,
    pubWsUrl: pendingPubWsUrl,
  });
  if (code) {
    roomCodeDisplay.textContent = code;
    lobbyControls.classList.add('hidden');
    roomActiveBox.classList.remove('hidden');
    syncGuestLocks();
    renderPlayerPings();
    renderHudNetPill();
    pushKillFeed(`HOSTING ROOM ${code}`);
  }
}

async function startJoin(rawCode) {
  const clean = sanitizeRoomCode(rawCode);
  roomCodeInput.value = clean;
  if (clean.length < 3) {
    roomCodeInput.focus();
    return;
  }
  hideNetBanner();
  const ok = await net.joinRoom(clean, {
    name: getCallsign(),
    strategy: relaySelect.value,
    wsUrl: wsUrlInput.value,
  });
  if (ok) {
    roomCodeDisplay.textContent = net.roomCode;
    lobbyControls.classList.add('hidden');
    roomActiveBox.classList.remove('hidden');
    syncGuestLocks();
    renderPlayerPings();
    renderHudNetPill();
  }
}

async function leaveOnlineRoom() {
  hideNetBanner();
  await net.disconnect();
  clearAllRemotes();
  poseSeq = 0;
  snapSeq = 0;
  lastSnapSeq = -1;
  inputSeq = 0;
  pendingInputs.length = 0;
  queuedJumpToSend = false;
  pendingBotHits.clear();
  predictedRemoteKills.clear();
  roomActiveBox.classList.add('hidden');
  lobbyControls.classList.remove('hidden');
  syncGuestLocks();
  renderPlayerPings();
  renderHudNetPill();
}

hostRoomBtn.addEventListener('click', () => startHost());
joinRoomBtn.addEventListener('click', () => startJoin(roomCodeInput.value));
roomCodeInput.addEventListener('input', () => {
  roomCodeInput.value = sanitizeRoomCode(roomCodeInput.value);
});
roomCodeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    startJoin(roomCodeInput.value);
  }
});

copyCodeBtn.addEventListener('click', async () => {
  if (!net.roomCode) return;
  const url = buildInviteUrl(net.roomCode, {
    relay: net.strategy,
    wsUrl: net.wsUrl,
    pubUrl: net.pubWsUrl,
  });
  try {
    await navigator.clipboard.writeText(url);
    copyCodeBtn.textContent = 'Copied!';
    setTimeout(() => { copyCodeBtn.textContent = 'Copy URL'; }, 1600);
  } catch {
    pushKillFeed(`ROOM ${net.roomCode}`);
  }
});

leaveRoomBtn.addEventListener('click', leaveOnlineRoom);
netBannerRetry.addEventListener('click', () => {
  const code = net.roomCode || roomCodeInput.value;
  if (code) startJoin(code);
});
netBannerSolo.addEventListener('click', () => {
  hideNetBanner();
  setPlayMode('solo');
});
netBannerHost.addEventListener('click', () => startHost());

// --- World & Entity Lifecycle ---
function rebuildCity(doReset = true) {
  cityGen.generate(config.city);
  lastCitySig = getCitySignature(config.city);
  navGraph.build(cityGen.bounds, config.city.maxHeight);
  rebuildSpline(doReset);
}

function rebuildSpline(respawn = false) {
  const curve = cityGen.buildSplineCurve(
    config.sim.splinePattern,
    config.sim.splineHeight,
    config.sim.loopSpline
  );
  splineSampler = buildSplineSampler(curve, 220);
  gizmos.rebuildSpline(curve);
  if (respawn) {
    resetMatch(false);
  }
}

function syncBotCount() {
  const target = Math.max(0, Math.min(24, Math.round(config.sim.botCount)));
  while (bots.length < target) {
    const idx = bots.length;
    const palette = BOT_PALETTE[idx % BOT_PALETTE.length];
    const bot = new GrapplerAI(scene, idx, palette);
    if (config.sim.mode === 'chase') {
      bot.spawnForChase(navGraph, player.position, config);
    } else if (splineSampler) {
      bot.spawnOnSpline(splineSampler, idx / Math.max(1, target), config.ai.maxHp);
    }
    bots.push(bot);
  }
  while (bots.length > target) {
    const removed = bots.pop();
    removed.dispose();
  }
  if (bots.length > 0) {
    config.sim.selectedBotIndex = Math.min(config.sim.selectedBotIndex, bots.length - 1);
  } else {
    config.sim.selectedBotIndex = 0;
  }
}

function resetMatch(broadcast = true) {
  projectiles.clear();
  if (config.sim.mode === 'chase') {
    player.kills = 0;
    player.deaths = 0;
    player.spawn(navGraph, isGuest() ? 1 : 0);
  }
  syncBotCount();
  for (let i = 0; i < bots.length; i++) {
    if (config.sim.mode === 'chase') {
      bots[i].spawnForChase(navGraph, player.position, config);
    } else if (splineSampler) {
      bots[i].spawnOnSpline(splineSampler, i / Math.max(1, bots.length), config.ai.maxHp);
    }
  }
  if (broadcast && isHost()) {
    net.sendReliable({ t: 'resetMatch' });
    net.sendReliable({ t: 'roster', list: buildRoster() });
  }
}

function applyMode(doReset = true) {
  const isChase = config.sim.mode === 'chase';
  brandModeTag.textContent = isChase ? 'ARENA' : 'SPLINE';
  player.setActive(isChase);
  crosshair.classList.toggle('hidden', inMainMenu || !isChase || settingsOpenInGame);
  playerHud.classList.toggle('hidden', inMainMenu || !isChase);
  controls.enabled = !inMainMenu && !isChase && !settingsOpenInGame;

  if (!isChase) {
    camera.position.copy(OVERVIEW_CAM_POS);
    controls.target.copy(OVERVIEW_TARGET);
    controls.autoRotate = config.sim.cameraMode === 'overview' && config.sim.autoOrbit;
    controls.update();
  }
  if (doReset) resetMatch(false);
}

function setCameraMode(mode) {
  config.sim.cameraMode = mode;
  controls.autoRotate = mode === 'overview' && config.sim.autoOrbit;
  camTransitionTimer = 0.9;
  lastBotPosForFollow = null;
}

function cycleBot() {
  if (bots.length === 0) return;
  config.sim.selectedBotIndex = (config.sim.selectedBotIndex + 1) % bots.length;
  if (config.sim.mode === 'spline' && config.sim.cameraMode === 'overview') {
    setCameraMode('follow');
  }
}

// --- Settings Drawer ---
const panel = new ControlPanel(config, {
  onClose: () => toggleSettingsInGame(false),
  onSettingChange: () => scheduleBroadcastSettings(false),
  onModeChange: () => {
    applyMode(true);
    scheduleBroadcastSettings(true);
  },
  onCameraModeChange: (val) => setCameraMode(val),
  onCycleBot: () => cycleBot(),
  onSelectSniper: (val) => selectSniper(val),
  onDeprecatedRifleChange: () => {
    updateLoadoutUI();
    scheduleBroadcastSettings(true);
  },
  onRebuildCity: () => {
    rebuildCity(true);
    scheduleBroadcastSettings(true);
  },
  onRebuildSpline: () => {
    rebuildSpline(false);
    scheduleBroadcastSettings(true);
  },
  onAtmosphereChange: () => {
    atmosphere.apply(config.city.atmosphere);
    cityGen.materials.setAtmosphere(config.city.atmosphere);
    player.setAtmosphere(config.city.atmosphere);
    scheduleBroadcastSettings(true);
  },
  onBotCountChange: () => {
    syncBotCountSliders();
    syncBotCount();
    scheduleBroadcastSettings(true);
  },
  onQueryModeChange: () => scheduleBroadcastSettings(false),
  onAudioChange: () => {
    sound.setEnabled(config.audio.enabled);
    sound.setVolume(config.audio.volume);
    sound.setAmbienceVolume(config.audio.ambienceVolume);
  },
  onPreviewKinetic: () => playKineticShot(),
  onPreviewMelee: () => playMeleeSlash(),
  onPreviewKill: () => playKillSound(),
  onGizmoToggle: () => {},
  onResetBots: () => resetMatch(true),
  onResetDefaults: () => {
    const fresh = createDefaultConfig();
    Object.assign(config.city, fresh.city);
    Object.assign(config.sim, fresh.sim);
    Object.assign(config.player, fresh.player);
    Object.assign(config.ai, fresh.ai);
    Object.assign(config.query, fresh.query);
    Object.assign(config.physics, fresh.physics);
    Object.assign(config.rope, fresh.rope);
    Object.assign(config.audio, fresh.audio);
    Object.assign(config.gizmos, fresh.gizmos);
    sound.setEnabled(config.audio.enabled);
    sound.setVolume(config.audio.volume);
    sound.setAmbienceVolume(config.audio.ambienceVolume);
    atmosphere.apply(config.city.atmosphere);
    player.setAtmosphere(config.city.atmosphere);
    rebuildCity(false);
    applyMode(true);
    syncBotCountSliders();
    updateLoadoutUI();
    panel.syncConfig(config);
    scheduleBroadcastSettings(true);
  },
});

// --- Initial Setup ---
atmosphere.apply(config.city.atmosphere);
player.setAtmosphere(config.city.atmosphere);
rebuildCity(false);
applyMode(true);
syncBotCountSliders();
updateLoadoutUI();
camera.position.copy(OVERVIEW_CAM_POS);
controls.target.copy(OVERVIEW_TARGET);
controls.autoRotate = true;
setMenuOpen(true);

// URL auto-launch params (?room=CODE&relay=ws&ws=...&role=host)
const launch = getLaunchParamsFromUrl();
if (launch.relay) {
  relaySelect.value = launch.relay;
  syncRelayUi();
}
if (launch.ws) {
  wsUrlInput.value = launch.ws;
}
if (launch.room) {
  setPlayMode('mp');
  roomCodeInput.value = launch.room;
  if (launch.role === 'host') {
    startHost(launch.room, launch.pub);
  } else {
    startJoin(launch.room);
  }
}

// --- Shortcuts (never pauses simulation) ---
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Tab') {
    e.preventDefault();
    toggleSettingsInGame();
  } else if (e.key === 'g' || e.key === 'G') {
    config.gizmos.enabled = !config.gizmos.enabled;
    panel.render();
  } else if ((e.key === 'c' || e.key === 'C') && config.sim.mode === 'spline') {
    cycleBot();
  } else if ((e.key === 'r' || e.key === 'R') && !isGuest()) {
    resetMatch(true);
  } else if (e.code === 'Escape' && !inMainMenu) {
    if (settingsOpenInGame) {
      toggleSettingsInGame(false);
    }
  }
});

// Resize
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  bloomPass.setSize(window.innerWidth, window.innerHeight);
});

// --- Camera Helpers ---
const _camDesiredPos = new THREE.Vector3();
const _camLookTarget = new THREE.Vector3();
const _velDir = new THREE.Vector3();

function updateSplineCamera(dt) {
  const mode = config.sim.cameraMode;
  if (mode === 'overview' || inMainMenu) {
    if (camTransitionTimer > 0) {
      camTransitionTimer = Math.max(0, camTransitionTimer - dt);
      camera.position.lerp(OVERVIEW_CAM_POS, Math.min(1, dt * 4.5));
      controls.target.lerp(OVERVIEW_TARGET, Math.min(1, dt * 5.0));
    }
    controls.autoRotate = inMainMenu || config.sim.autoOrbit;
    controls.update();
    return;
  }

  controls.autoRotate = false;
  const bot = bots[config.sim.selectedBotIndex];
  if (!bot) {
    controls.update();
    return;
  }

  if (mode === 'follow') {
    if (!lastBotPosForFollow) {
      lastBotPosForFollow = bot.position.clone();
    }
    camera.position.x += bot.position.x - lastBotPosForFollow.x;
    camera.position.y += bot.position.y - lastBotPosForFollow.y;
    camera.position.z += bot.position.z - lastBotPosForFollow.z;
    lastBotPosForFollow.copy(bot.position);

    if (camTransitionTimer > 0) {
      camTransitionTimer = Math.max(0, camTransitionTimer - dt);
      _velDir.copy(bot.velocity);
      if (_velDir.lengthSq() < 1) _velDir.set(1, 0, 1);
      _velDir.normalize();
      _camDesiredPos
        .copy(bot.position)
        .addScaledVector(_velDir, -24)
        .add(new THREE.Vector3(12, 11, 12));
      camera.position.lerp(_camDesiredPos, Math.min(1, dt * 4.2));
    }
    controls.target.lerp(bot.position, Math.min(1, dt * 10));
    controls.update();
  } else {
    _velDir.copy(bot.velocity);
    if (_velDir.lengthSq() < 1) _velDir.set(0, 0, 1);
    else _velDir.normalize();
    _camDesiredPos.copy(bot.position).addScaledVector(_velDir, -18).add(new THREE.Vector3(0, 7.5, 0));
    _camLookTarget.copy(bot.position).addScaledVector(_velDir, 8);
    camera.position.lerp(_camDesiredPos, Math.min(1, dt * 3.8));
    controls.target.lerp(_camLookTarget, Math.min(1, dt * 6.5));
    controls.update();
  }
}

// --- Adaptive Accessible Text Contrast ---
function applyAdaptiveContrast(state) {
  if (!state) return;
  hudFps.classList.toggle('ui-dark-ink', state.topLeft);
  hudTopRight.classList.toggle('ui-dark-ink', state.topRight);
  playerHud.classList.toggle('ui-dark-ink', state.bottomLeft);
  crosshair.classList.toggle('ui-dark-ink', state.center);
  mainMenu.classList.toggle('ui-dark-ink', state.topLeft || state.center);
}

// --- Main Loop (Simulation NEVER pauses behind menu) ---
let lastTime = performance.now();
let physicsAccum = 0;
const FIXED_DT = 1 / 120;
let fpsFrames = 0;
let fpsTimer = 0;
let poseSendAccum = 0;
let snapSendAccum = 0;

function r3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}
function r2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function tickFrame(now) {
  const rawDt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  fpsFrames++;
  fpsTimer += rawDt;
  if (fpsTimer >= 0.4) {
    statFps.textContent = Math.round(fpsFrames / fpsTimer);
    fpsFrames = 0;
    fpsTimer = 0;
  }

  if (hitMarkerTimer > 0) {
    hitMarkerTimer -= rawDt;
    if (hitMarkerTimer <= 0) chHit.classList.remove('active');
  }
  if (damageFlashTimer > 0) {
    damageFlashTimer -= rawDt;
    if (damageFlashTimer <= 0) damageFlash.classList.remove('active');
  }

  const isChase = config.sim.mode === 'chase';
  const isPlayingChase = isChase && !inMainMenu;
  const activeInputs = isPlayingChase && !settingsOpenInGame;
  const dt = rawDt * config.sim.timeScale;
  const guestMode = isGuest();
  const hostMode = isHost();

  // 1. Player input & weapons
  const hitCallbacks = {
    onShootRifle: (origin, dir) => {
      sound.play('rifle', { gain: 0.36, pitchJitter: 0.08, maxDuration: 0.35 });
      if (isMP()) {
        net.sendReliable({
          t: 'shot',
          fromId: net.selfId,
          w: 'rifle',
          start: [r2(origin.x), r2(origin.y), r2(origin.z)],
          dir: [r2(dir.x), r2(dir.y), r2(dir.z)],
          color: PLAYER_PALETTE.projectile,
        });
      }
    },
    onShootRail: (start, end) => {
      sound.play('rail', { gain: 0.58, pitchJitter: 0.065, maxDuration: 0.72 });
      if (isMP()) {
        net.sendReliable({
          t: 'shot',
          fromId: net.selfId,
          w: 'rail',
          start: [r2(start.x), r2(start.y), r2(start.z)],
          end: [r2(end.x), r2(end.y), r2(end.z)],
          color: PLAYER_PALETTE.projectile,
        });
      }
    },
    onShootKinetic: (start, end) => {
      playKineticShot();
      if (isMP()) {
        net.sendReliable({
          t: 'shot',
          fromId: net.selfId,
          w: 'kinetic',
          start: [r2(start.x), r2(start.y), r2(start.z)],
          end: [r2(end.x), r2(end.y), r2(end.z)],
        });
      }
    },
    onSwordSlash: (pos, dir) => {
      playMeleeSlash();
      if (isMP()) {
        net.sendReliable({
          t: 'sword',
          fromId: net.selfId,
          pos: [r2(pos.x), r2(pos.y), r2(pos.z)],
          dir: [r2(dir.x), r2(dir.y), r2(dir.z)],
        });
      }
    },
    onGrapple: () => sound.play('grapple', { gain: 0.48, pitchJitter: 0.09, maxDuration: 0.45 }),
    onPlayerHitBot: (bot, dmg, dir, kb) => {
      if (guestMode) {
        // Full Client-Side Prediction: instant knockback, flash, particles, hitmarker & kill sound!
        const hitSeq = ++hitSeqCounter;
        const predictedKilled = bot.predictDamage(dmg, dir, kb, hitSeq);
        pendingBotHits.set(hitSeq, { botIdx: bot.index, predictedKilled });
        flashHitMarker(predictedKilled);
        if (predictedKilled) {
          player.kills++;
          player.addShake(0.22);
          playKillSound();
        } else {
          sound.play('hit', { gain: 0.5, pitchJitter: 0.08, maxDuration: 0.25 });
        }
        net.sendReliable({
          t: 'hitBot',
          hitSeq,
          botIdx: bot.index,
          dmg,
          dir: [r3(dir.x), r3(dir.y), r3(dir.z)],
          kb,
        });
        return predictedKilled;
      }
      const killed = bot.takeDamage(dmg, dir, kb);
      flashHitMarker(killed);
      if (killed) {
        player.kills++;
        bot.respawnTimer = config.ai.respawnDelay;
        player.addShake(0.22);
        playKillSound();
      } else {
        sound.play('hit', { gain: 0.5, pitchJitter: 0.08, maxDuration: 0.25 });
      }
      return killed;
    },
    onPlayerHitRemote: (rp, dmg, dir, kb) => {
      if (!isMP()) return;
      if (hostMode) {
        // Host is 100% AUTHORITATIVE: apply damage, knockback & death directly to ServerPlayer!
        const sp = serverPlayers.get(rp.id);
        if (!sp || !sp.alive) return;
        const died = sp.takeDamage(dmg, dir, kb, config.player.respawnDelay);
        rp.applyFromServerPlayer(sp, config.player.maxHp);
        rp.triggerHitFlash();
        flashHitMarker(died);
        if (died) {
          player.kills++;
          player.addShake(0.28);
          playKillSound();
          pushKillFeed(`YOU ✕ ${sp.name}`, 'self');
          net.sendReliable({
            t: 'playerKilled',
            victimId: sp.id,
            victimName: sp.name,
            killerId: 'host',
            killerName: getCallsign(),
          });
          net.sendReliable({ t: 'roster', list: buildRoster() });
        } else {
          sound.play('hit', { gain: 0.55, pitchJitter: 0.07, maxDuration: 0.22 });
        }
        net.sendReliable(
          {
            t: 'damagePlayer',
            targetId: rp.id,
            attackerId: 'host',
            dmg,
            dir: [r3(dir.x), r3(dir.y), r3(dir.z)],
            kb,
            alreadyApplied: true,
          },
          rp.id
        );
        return;
      }
      // Guest: Client-Side Prediction for instant hit feel + send to Host for authoritative apply!
      const predictedKill = rp.predictDamage(dmg);
      flashHitMarker(predictedKill);
      if (predictedKill) {
        predictedRemoteKills.add(rp.id);
        player.kills++;
        player.addShake(0.28);
        playKillSound();
        setTimeout(() => predictedRemoteKills.delete(rp.id), 2500);
      } else {
        sound.play('hit', { gain: 0.55, pitchJitter: 0.07, maxDuration: 0.22 });
      }
      net.sendReliable({
        t: 'damagePlayer',
        targetId: rp.id,
        attackerId: net.selfId,
        dmg,
        dir: [r3(dir.x), r3(dir.y), r3(dir.z)],
        kb,
      });
    },
    onBotHitPlayer: () => {
      flashDamage();
      sound.play('hurt', { gain: 0.68, pitchJitter: 0.075, maxDuration: 0.45 });
    },
    onBotHitRemote: (rp, dmg, dir, kb) => {
      if (!hostMode) return;
      const sp = serverPlayers.get(rp.id);
      if (sp && sp.alive) {
        const died = sp.takeDamage(dmg, dir, kb, config.player.respawnDelay);
        if (died) {
          pushKillFeed(`BOT ✕ ${sp.name}`);
          net.sendReliable({
            t: 'playerKilled',
            victimId: sp.id,
            victimName: sp.name,
            killerId: 'bot',
            killerName: 'BOT',
          });
        }
      }
      net.sendReliable(
        {
          t: 'damagePlayer',
          targetId: rp.id,
          attackerId: 'bot',
          dmg,
          dir: [r3(dir.x), r3(dir.y), r3(dir.z)],
          kb,
          alreadyApplied: true,
        },
        rp.id
      );
    },
  };

  if (activeInputs) {
    player.serverControlled = guestMode;
    player.updateActions(dt, cityGen.buildingColliders, bots, projectiles, navGraph, hitCallbacks, remotePlayersList);
  } else if (isPlayingChase && !player.alive && !guestMode) {
    player.respawnTimer -= dt;
    if (player.respawnTimer <= 0) player.spawn(navGraph, Math.floor(Math.random() * 6));
  } else if (isPlayingChase && !player.alive && guestMode) {
    player.respawnTimer = Math.max(0, player.respawnTimer - dt);
  }

  // 2. Bots (Solo & Host simulate AI + physics; Guest renders Host snapshots!)
  const botCombatCb = {
    onBotShoot: (dist, botIdx, origin, dir, speed, color) => {
      if (!inMainMenu) {
        const vol = Math.max(0.05, Math.min(0.32, (1 - dist / 100) * 0.34));
        sound.play('botShot', { gain: vol, rate: 0.92, pitchJitter: 0.08, maxDuration: 0.3 });
      }
      if (hostMode) {
        net.sendReliable({
          t: 'botShot',
          botIdx,
          origin: [r2(origin.x), r2(origin.y), r2(origin.z)],
          dir: [r2(dir.x), r2(dir.y), r2(dir.z)],
          speed,
          color,
        });
      }
    },
    onBotMelee: (_dist, _died, botIdx, pos, dir) => {
      if (!inMainMenu) {
        flashDamage();
        playMeleeSlash();
        sound.play('hurt', { gain: 0.65, pitchJitter: 0.08, maxDuration: 0.42 });
      }
      if (hostMode) {
        net.sendReliable({
          t: 'botSword',
          botIdx,
          pos: [r2(pos.x), r2(pos.y), r2(pos.z)],
          dir: [r2(dir.x), r2(dir.y), r2(dir.z)],
        });
      }
    },
    onBotMeleeRemote: (rp, dmg, dir, kb, botIdx) => {
      if (!hostMode) return;
      const sp = serverPlayers.get(rp.id);
      if (sp && sp.alive) {
        const died = sp.takeDamage(dmg, dir, kb, config.player.respawnDelay);
        if (died) {
          pushKillFeed(`BOT ✕ ${sp.name}`);
          net.sendReliable({
            t: 'playerKilled',
            victimId: sp.id,
            victimName: sp.name,
            killerId: 'bot',
            killerName: 'BOT',
          });
        }
      }
      net.sendReliable({
        t: 'botSword',
        botIdx,
        pos: [r3(bots[botIdx].position.x), r3(bots[botIdx].position.y), r3(bots[botIdx].position.z)],
        dir: [r3(dir.x), r3(dir.y), r3(dir.z)],
      });
      net.sendReliable(
        {
          t: 'damagePlayer',
          targetId: rp.id,
          attackerId: 'bot',
          dmg,
          dir: [r3(dir.x), r3(dir.y), r3(dir.z)],
          kb,
          alreadyApplied: true,
        },
        rp.id
      );
    },
  };

  let aiTargets = null;
  if (isChase) {
    if (hostMode && serverPlayersList.length > 0) {
      aiTargets = [];
      if (isPlayingChase) aiTargets.push(player);
      for (let i = 0; i < serverPlayersList.length; i++) {
        if (serverPlayersList[i].inArena) aiTargets.push(serverPlayersList[i]);
      }
      if (aiTargets.length === 0) aiTargets = null;
    } else if (isPlayingChase) {
      aiTargets = player;
    }
  }

  if (!guestMode) {
    for (let i = 0; i < bots.length; i++) {
      bots[i].updateAI(dt, splineSampler, navGraph, cityGen.buildingColliders, aiTargets, projectiles, config, botCombatCb);
    }
  }

  // 3. Fixed-timestep 120 Hz physics substeps
  //    - Host is AUTHORITATIVE for itself, ALL Guest ServerPlayers, AND ALL bots!
  //    - Guest runs Client-Side Prediction (CSP) with input buffer & replays on snapshot reconciliation!
  physicsAccum += dt;
  let steps = 0;
  while (physicsAccum >= FIXED_DT && steps < 8) {
    if (isPlayingChase) {
      player.savePrevState();
      if (guestMode) {
        const moveInp = player.sampleMoveInput();
        moveInp.jump = player.consumeQueuedJump();
        if (moveInp.jump) queuedJumpToSend = true;
        const seq = ++inputSeq;
        player.stepPhysics(FIXED_DT, cityGen.buildingColliders, moveInp);
        pendingInputs.push({
          seq,
          input: moveInp,
          grappleActive: player.grappleActive,
          grapplePoint: player.grapplePoint.clone(),
          grappleInitDist: player.grappleInitDist,
        });
        if (pendingInputs.length > 180) pendingInputs.shift();
      } else {
        player.stepPhysics(FIXED_DT, cityGen.buildingColliders);
      }
    }
    if (!guestMode) {
      if (hostMode) {
        for (let i = 0; i < serverPlayersList.length; i++) {
          serverPlayersList[i].stepAuthoritative(FIXED_DT, cityGen.buildingColliders, navGraph, config.player, config.physics);
        }
      }
      for (let i = 0; i < bots.length; i++) {
        bots[i].savePrevState();
        bots[i].stepPhysics(FIXED_DT, splineSampler, navGraph, cityGen.buildingColliders, aiTargets, config);
      }
    } else {
      for (let i = 0; i < bots.length; i++) {
        bots[i].savePrevState();
        bots[i].stepPredictedPhysics(FIXED_DT, cityGen.buildingColliders, config);
      }
    }
    physicsAccum -= FIXED_DT;
    steps++;
  }
  if (steps === 8) physicsAccum = 0;
  const interpAlpha = Math.max(0, Math.min(1, physicsAccum / FIXED_DT));

  // On Host, keep remote player visual meshes locked straight to authoritative ServerPlayers
  if (hostMode) {
    for (let i = 0; i < serverPlayersList.length; i++) {
      const sp = serverPlayersList[i];
      const rp = remotePlayers.get(sp.id);
      if (rp) rp.applyFromServerPlayer(sp, config.player.maxHp);
    }
  }

  // 4. Projectiles
  projectiles.update(dt, cityGen.buildingColliders, isPlayingChase ? player : null, bots, hitCallbacks, remotePlayersList);

  // 5. Visuals & camera (skip heavy render work when Host tab is hidden in background)
  const shouldRender = !document.hidden;
  if (shouldRender) {
    for (let i = 0; i < bots.length; i++) {
      bots[i].updateVisuals(dt, config.rope, interpAlpha);
    }
    for (let i = 0; i < remotePlayersList.length; i++) {
      if (hostMode) {
        // Host already sits directly on authoritative ServerPlayer coords — just animate rope/slash/flash!
        const rp = remotePlayersList[i];
        rp.root.visible = rp.alive && rp.hasReceivedPose;
        rp.root.position.copy(rp.position);
        rp.ropeVisual.update(rawDt, config.rope);
        if (rp.hitFlashTimer > 0) {
          rp.hitFlashTimer -= rawDt;
          rp.material.emissive.setHex(0xffffff);
          rp.material.emissiveIntensity = 0.7 * Math.max(0, rp.hitFlashTimer / 0.12);
        } else {
          rp.material.emissiveIntensity = 0;
        }
        if (rp.swordSwingAge >= 0) {
          const dur = 0.22;
          rp.swordSwingAge += rawDt;
          const t = rp.swordSwingAge / dur;
          if (t >= 1) {
            rp.swordSwingAge = -1;
            rp.swordPivot.visible = false;
          } else {
            rp.swordPivot.position.copy(rp.position);
            rp.swordBlade.rotation.y = (t - 0.5) * 2.4 * rp.swordSwingDir;
            rp.swordArc.scale.setScalar(0.75 + t * 0.55);
            rp.swordArc.material.opacity = (1 - t) * 0.72;
            rp.swordBlade.material.opacity = 1 - t;
          }
        }
      } else {
        remotePlayersList[i].update(rawDt, config.rope, cityGen.buildingColliders, config.player, config.physics);
      }
    }
    if (isPlayingChase) {
      player.updateVisuals(rawDt, cityGen.buildingColliders, interpAlpha);
    } else {
      updateSplineCamera(rawDt);
    }
  }

  // 6. Network: Guest sends INPUTS (40 Hz + immediate on jump/grapple edge); Host broadcasts authoritative SNAPSHOT (30 Hz)
  if (isMP()) {
    if (guestMode) {
      inputSendAccum += rawDt;
      const gNow = player.grappleGun.isGrappling();
      const grappleEdge = gNow !== lastGrappleActiveSent;
      if (inputSendAccum >= 0.025 || queuedJumpToSend || grappleEdge) {
        inputSendAccum = 0;
        lastGrappleActiveSent = gNow;
        const inp = player.sampleMoveInput();
        const gp = gNow ? player.grappleGun.getGrapplePoint() : null;
        net.sendInput({
          seq: inputSeq,
          n: getCallsign(),
          f: inp.fwd,
          r: inp.right,
          y: r3(player.yaw),
          p: r3(player.pitch),
          j: queuedJumpToSend ? 1 : 0,
          w: config.player.weapon,
          in: isPlayingChase ? 1 : 0,
          g: gNow ? 1 : 0,
          gx: gNow ? r3(gp.x) : 0,
          gy: gNow ? r3(gp.y) : 0,
          gz: gNow ? r3(gp.z) : 0,
          gi: gNow ? r3(player.grappleGun.initialDistance) : 0,
        });
        queuedJumpToSend = false;
      }
    } else if (hostMode && net.guests.size > 0) {
      snapSendAccum += rawDt;
      if (snapSendAccum >= 0.033) {
        snapSendAccum = 0;
        const botStates = new Array(bots.length);
        for (let i = 0; i < bots.length; i++) {
          botStates[i] = bots[i].getNetState();
        }
        const hg = player.grappleGun.isGrappling();
        const hgp = hg ? player.grappleGun.getGrapplePoint() : null;
        const playerStates = [
          [
            'host',
            getCallsign(),
            r3(player.position.x),
            r3(player.position.y),
            r3(player.position.z),
            r3(player.velocity.x),
            r3(player.velocity.y),
            r3(player.velocity.z),
            r3(player.yaw),
            r3(player.pitch),
            player.grounded ? 1 : 0,
            r3(player.coyoteTimer),
            player.airJumpsLeft,
            Math.ceil(player.hp),
            player.alive && isPlayingChase ? 1 : 0,
            player.kills,
            player.deaths,
            hg ? 1 : 0,
            hg ? r3(hgp.x) : 0,
            hg ? r3(hgp.y) : 0,
            hg ? r3(hgp.z) : 0,
            hg ? r3(player.grappleGun.initialDistance) : 0,
            config.player.weapon,
            0,
          ],
        ];
        for (let i = 0; i < serverPlayersList.length; i++) {
          playerStates.push(serverPlayersList[i].toNetTuple());
        }
        net.sendSnapshot({ seq: ++snapSeq, players: playerStates, bots: botStates });
      }
    }
  }

  if (shouldRender) {
    atmosphere.update(rawDt);
    gizmos.update(bots, config.gizmos, config.sim.selectedBotIndex, isChase);
  }

  // Telemetry HUD
  let aliveCount = 0;
  for (let i = 0; i < bots.length; i++) {
    if (bots[i].alive) aliveCount++;
  }
  statAlive.textContent = aliveCount;
  statBots.textContent = bots.length;
  statKills.textContent = player.kills;

  if (isPlayingChase) {
    const pct = Math.max(0, Math.min(100, (player.hp / config.player.maxHp) * 100));
    playerHpVal.textContent = Math.ceil(player.hp);
    playerHpFill.style.width = `${pct}%`;
    const isDarkInk = playerHud.classList.contains('ui-dark-ink');
    playerHpFill.style.background =
      player.regenFlashTimer > 0
        ? '#22c55e'
        : pct <= 25
          ? '#ef4444'
          : pct <= 55
            ? '#f59e0b'
            : isDarkInk
              ? '#0e161f'
              : '#f2f7fb';
    if (!player.alive) {
      playerRespawnMsg.classList.remove('hidden');
      playerRespawnMsg.textContent = `RESPAWNING ${player.respawnTimer.toFixed(1)}S`;
    } else {
      playerRespawnMsg.classList.add('hidden');
    }
  }

  if (shouldRender) {
    composer.render();

    const contrastState = contrastSampler.update(rawDt);
    if (contrastState) applyAdaptiveContrast(contrastState);
  }
}

function rAfLoop(now) {
  requestAnimationFrame(rAfLoop);
  if (document.hidden && isHost() && net.guests.size > 0) return;
  tickFrame(now);
}

// Keep Host authoritative simulation ticking at 30 Hz even when Host tab is in the background!
setInterval(() => {
  if (document.hidden && isHost() && net.guests.size > 0) {
    tickFrame(performance.now());
  }
}, 33);

requestAnimationFrame(rAfLoop);
