export function createDefaultConfig() {
  return {
    // --- City Generator (user default 8×8 towering metropolis, seed 464) ---
    city: {
      gridWidth: 8,
      gridDepth: 8,
      buildingWidth: 20,
      buildingDepth: 20,
      minHeight: 72,
      maxHeight: 120,
      streetGapX: 25,
      streetGapZ: 25,
      seed: 464,
      atmosphere: 'warm', // 'warm' (Vice Gold) | 'studio' (Noon) | 'dark' (Night Rain)
      showProps: false,
      structured: true, // holes, stepped towers, corner notches, & skybridges!
    },

    // --- Simulation & Mode ---
    sim: {
      mode: 'chase', // 'chase' (default playable TPS arena) | 'spline' (loop demo)
      botCount: 15,
      splinePattern: 'loop',
      splineHeight: 38,
      loopSpline: true,
      paused: false,
      timeScale: 1.0,
      cameraMode: 'overview', // used in 'spline' mode: 'overview' | 'follow' | 'chase'
      selectedBotIndex: 0,
      autoOrbit: true,
    },

    // --- Player Third-Person Shooter Ball (original calm speed + heavier gravity) ---
    player: {
      maxHp: 100,
      regenEnabled: true,
      regenDelay: 3.5, // seconds without taking damage before healing starts
      regenAmount: 10, // HP restored per tick
      regenInterval: 0.6, // seconds between ticks
      moveSpeed: 24,
      airControl: 30,
      accelMult: 1.0, // default acceleration — grappling drives high-speed momentum!
      grappleSwingBoost: 38, // press W while grappling to pump swing speed
      jumpSpeed: 19,
      grappleRange: 95,
      springForce: 54,
      damperValue: 5.5,
      massScaleValue: 0.58,
      maxDistanceRatio: 0.68,
      minDistanceRatio: 0.12,
      fireCooldown: 0.11,
      projectileSpeed: 240,
      damage: 20,
      knockback: 14,
      enableRifle: false, // Rifle is deprecated — hidden unless toggled on in Settings
      selectedSniper: 'rail', // 'rail' | 'kinetic' — chosen on Main Menu (only 1 active at a time)
      weapon: 'rail', // active weapon ('rail' | 'kinetic' | 'rifle' if enabled)
      rifleSpreadDeg: 0.7,
      railCooldown: 0.62,
      railDamage: 75,
      railOneShot: true,
      railKnockback: 38,
      railRange: 280,
      kineticCooldown: 0.72,
      kineticDamage: 80,
      kineticKnockback: 42,
      kineticRange: 300,
      kineticSound: 'fps', // see KINETIC_SOUNDS
      swordRange: 9.0,
      swordDamage: 100,
      swordKnockback: 44,
      swordCooldown: 0.35,
      swordLunge: 0,
      swordSound: 'metal', // see MELEE_SOUNDS
      respawnDelay: 2.5,
      camDistance: 12.5,
      camHeight: 4.2,
      mouseSensitivity: 0.0022,
      invertY: false,
    },

    // --- Bot Combat, Navigation & Smooth Height ---
    ai: {
      climbSpeed: 28.0,
      repathInterval: 0.2,
      shootRange: 80,
      fireCooldown: 1.15,
      projectileSpeed: 68,
      damage: 10,
      knockback: 14,
      spreadDeg: 4.2,
      maxHp: 100,
      respawnDelay: 4.0,
      meleeRange: 8.5,
      meleeDamage: 22,
      meleeKnockback: 34,
      meleeCooldown: 1.35,
      // Smart AI tuning
      aimLead: 0.78, // 0 = aim directly at player, 1 = full velocity lead
      strafeForce: 22, // unused (pure grapple movement)
      dodgeStrength: 18, // unused (pure grapple movement)
      dodgeChance: 0.55,
      flankSpread: 30, // street-offset spread so bots pinch instead of clumping
      smartRush: true, // rusher bots close in for melee when sword is ready
    },

    // --- Raycasting / SphereCast Query (matches GrapplerAI.cs & GrapplingQuery.cs) ---
    query: {
      lookAheadDistance: 12,
      minQueryHeight: 2,
      maxQueryHeight: 15,
      heightDivisions: 3,
      distanceDepth: 22,
      queryRadius: 1.5, // 0 = pure Raycast, >0 = SphereCast
    },

    // --- Spring Joint & Swing Control (original speeds + crisp heavier gravity) ---
    physics: {
      springForce: 40,
      damperValue: 4.0,
      massScaleValue: 0.6,
      maxDistanceRatio: 0.725,
      minDistanceRatio: 0.2,
      minSwingDuration: 0.1,
      maxSwingDuration: 1.0,
      releaseOffset: 0.2,
      forwardPushForce: 45,
      gravity: 22.0,
      linearDamping: 0.5,
      enableCollision: true,
    },

    // --- Wavy Rope Animation (exact Unity GrappleCity.unity overrides!) ---
    rope: {
      quality: 96,
      strength: 1500,
      damper: 14,
      velocity: 15,
      waveCount: 3,
      waveHeight: 5.0,
      shootSpeed: 12,
      thickness: 0.085,
    },

    // --- Audio ---
    audio: {
      enabled: true,
      volume: 0.65,
      ambienceVolume: 0.3,
      killSound: 'shatter', // see KILL_SOUNDS
    },

    // --- Debug Gizmos ---
    gizmos: {
      enabled: false, // cleaner default for playable TPS arena; toggle anytime with G
      showSpline: true,
      showQueryRays: true,
      showPlaneAxes: true,
      showTargets: true,
      onlySelectedBot: false,
    },
  };
}

export const KILL_SOUNDS = [
  { id: 'shatter', label: 'Glass Shatter', file: './sounds/kill_shatter.mp3', gain: 0.78, maxDuration: 0.75 },
  { id: 'pop', label: 'Crisp Pop', file: './sounds/kill_pop.mp3', gain: 0.9, maxDuration: 0.4 },
  { id: 'bass', label: 'Short Bass Hit', file: './sounds/kill_bass.mp3', gain: 0.85, maxDuration: 0.55 },
  { id: 'metal', label: 'Metal Hammer', file: './sounds/kill_metal.mp3', gain: 0.76, maxDuration: 0.5 },
  { id: 'blast', label: 'Energy Blast', file: './sounds/kill_blast.mp3', gain: 0.68, maxDuration: 0.65 },
  { id: 'impact', label: 'Big Impact', file: './sounds/kill_impact.mp3', gain: 0.68, maxDuration: 0.75 },
  { id: 'punch', label: 'Strong Punch', file: './sounds/kill_punch.mp3', gain: 0.8, maxDuration: 0.5 },
  { id: 'splash', label: 'Water Splash (Prev)', file: './sounds/kill.mp3', gain: 0.85, maxDuration: 0 },
];

export const MELEE_SOUNDS = [
  { id: 'metal', label: 'Metal Blade Whoosh', file: './sounds/melee_metal.mp3', gain: 0.78, rate: 1.05, maxDuration: 0.5 },
  { id: 'punchAir', label: 'Punch Through Air', file: './sounds/melee_punchair.mp3', gain: 0.85, rate: 1.12, maxDuration: 0.45 },
  { id: 'airWoosh', label: 'Air Woosh', file: './sounds/melee_airwoosh.mp3', gain: 0.8, rate: 1.25, maxDuration: 0.45 },
  { id: 'katana', label: 'Katana Cut (CC0)', file: './sounds/melee_katana.mp3', gain: 0.88, rate: 1.0, maxDuration: 0.5 },
  { id: 'whip', label: 'Energy Whip', file: './sounds/melee_whip.mp3', gain: 0.7, rate: 1.1, maxDuration: 0.45 },
  { id: 'whoosh', label: 'Fast Whoosh (Prev)', file: './sounds/sword.mp3', gain: 0.72, rate: 1.35, maxDuration: 0.36 },
];

export const KINETIC_SOUNDS = [
  { id: 'fps', label: 'FPS Sniper (Current)', file: './sounds/sniper_fps.mp3', gain: 0.5 },
  { id: 'alt', label: 'FPS Sniper Alt', file: './sounds/sniper_alt.mp3', gain: 0.5 },
  { id: 'classic', label: 'Classic Sniper', file: './sounds/sniper_classic.mp3', gain: 0.56 },
  { id: 'm24', label: 'M24 Sniper', file: './sounds/sniper_m24.mp3', gain: 0.58 },
  { id: 'm2010', label: 'M2010 Field ESR', file: './sounds/sniper_m2010.mp3', gain: 0.56 },
  { id: 'echoey', label: 'Sniper Echoey', file: './sounds/sniper_echoey.mp3', gain: 0.56 },
  { id: 'kill01', label: 'Instant Kill 01', file: './sounds/sniper_kill01.mp3', gain: 0.56 },
  { id: 'kill02', label: 'Instant Kill 02', file: './sounds/sniper_kill02.mp3', gain: 0.56 },
  { id: 'scifi', label: 'Sci-Fi Sniper', file: './sounds/sniper_scifi.mp3', gain: 0.54 },
  { id: 'heavy', label: 'Sniper Heavy', file: './sounds/sniper_heavy.mp3', gain: 0.56 },
  { id: 'woods', label: 'Woods Boom', file: './sounds/sniper_woods.mp3', gain: 0.56 },
  { id: 'rifle02', label: 'Rifle Shot 02', file: './sounds/sniper_rifle02.mp3', gain: 0.56 },
  { id: 'cgun', label: 'Classic Gunshot', file: './sounds/sniper_cgun.mp3', gain: 0.56 },
];

export const PLAYER_PALETTE = {
  name: 'Player',
  primary: 0x0f172a, // crisp dark obsidian ball so it pops on light Studio floor & against colored bots
  primaryDarkTheme: 0xf8fafc,
  accent: 0x38bdf8,
  rope: 0xffffff, // crisp white player rope as requested
  projectile: 0x38bdf8,
};

// Matches Unity's clean solid minimalist colors (Red.mat, Prototype_Scaling_Mantis, etc.)
export const BOT_PALETTE = [
  { name: 'Red', primary: 0xef4444, accent: 0xffffff, rope: 0xf8fafc, glow: '#ef4444' },
  { name: 'Mantis', primary: 0x22c55e, accent: 0xffffff, rope: 0xf8fafc, glow: '#22c55e' },
  { name: 'Amber', primary: 0xf59e0b, accent: 0xffffff, rope: 0xf8fafc, glow: '#f59e0b' },
  { name: 'Violet', primary: 0x8b5cf6, accent: 0xffffff, rope: 0xf8fafc, glow: '#8b5cf6' },
  { name: 'Coral', primary: 0xf43f5e, accent: 0xffffff, rope: 0xf8fafc, glow: '#f43f5e' },
  { name: 'Teal', primary: 0x14b8a6, accent: 0xffffff, rope: 0xf8fafc, glow: '#14b8a6' },
  { name: 'Sky', primary: 0x0ea5e9, accent: 0xffffff, rope: 0xf8fafc, glow: '#0ea5e9' },
  { name: 'Orange', primary: 0xf97316, accent: 0xffffff, rope: 0xf8fafc, glow: '#f97316' },
];
