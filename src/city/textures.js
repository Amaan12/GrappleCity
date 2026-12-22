import * as THREE from 'three';

/**
 * Photoreal minimalist architectural PBR materials (zero noisy clutter or fake windows):
 * - Tinted Low-E Curtain Glass (reflects real golden sky & sun!)
 * - Brushed Anodized Titanium / Slate Metal
 * - Board-Formed Architectural Concrete
 * - Warm Vice City Travertine / Limestone
 * - Deep Midnight Architectural Steel
 *
 * Every material carries albedo + roughnessMap + bumpMap + real IBL envMapIntensity,
 * with subtle bottom-edge AO grounding so towering monoliths look physically anchored.
 */
const ARCH_PALETTES = [
  {
    name: 'Anodized_Slate',
    base: '#252c36',
    seam: 'rgba(0,0,0,0.28)',
    highlight: 'rgba(255,255,255,0.09)',
    tick: 'rgba(255,255,255,0.18)',
    edge: '#475569',
    roughBase: 0.42,
    roughVar: 0.14,
    metalness: 0.58,
    envIntensity: 1.35,
    bumpScale: 0.08,
    kind: 'metal',
  },
  {
    name: 'LowE_Sapphire_Glass',
    base: '#1e3a5f',
    seam: 'rgba(10,20,38,0.42)',
    highlight: 'rgba(186,230,253,0.18)',
    tick: 'rgba(224,242,254,0.28)',
    edge: '#5a8ab8',
    roughBase: 0.12,
    roughVar: 0.08,
    metalness: 0.72,
    envIntensity: 1.65,
    bumpScale: 0.04,
    kind: 'glass',
  },
  {
    name: 'Ocean_Teal_Glass',
    base: '#234a59',
    seam: 'rgba(8,26,34,0.38)',
    highlight: 'rgba(165,243,252,0.16)',
    tick: 'rgba(207,250,254,0.26)',
    edge: '#5d98a8',
    roughBase: 0.14,
    roughVar: 0.09,
    metalness: 0.68,
    envIntensity: 1.55,
    bumpScale: 0.04,
    kind: 'glass',
  },
  {
    name: 'Architectural_Concrete',
    base: '#b8bdc4',
    seam: 'rgba(30,36,44,0.22)',
    highlight: 'rgba(255,255,255,0.22)',
    tick: 'rgba(255,255,255,0.34)',
    edge: '#dce1e8',
    roughBase: 0.74,
    roughVar: 0.16,
    metalness: 0.05,
    envIntensity: 0.85,
    bumpScale: 0.12,
    kind: 'concrete',
  },
  {
    name: 'Coastal_Travertine',
    base: '#c9beb0',
    seam: 'rgba(72,58,44,0.20)',
    highlight: 'rgba(255,250,240,0.20)',
    tick: 'rgba(255,248,235,0.32)',
    edge: '#e6ddd0',
    roughBase: 0.78,
    roughVar: 0.14,
    metalness: 0.04,
    envIntensity: 0.78,
    bumpScale: 0.13,
    kind: 'concrete',
  },
  {
    name: 'Midnight_Steel',
    base: '#192231',
    seam: 'rgba(0,0,0,0.38)',
    highlight: 'rgba(148,163,184,0.12)',
    tick: 'rgba(203,213,225,0.22)',
    edge: '#3b4a63',
    roughBase: 0.34,
    roughVar: 0.12,
    metalness: 0.65,
    envIntensity: 1.45,
    bumpScale: 0.06,
    kind: 'metal',
  },
];

function hash2D(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function createArchMaps(p) {
  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const ctx = cCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');

  // Base fill
  ctx.fillStyle = p.base;
  ctx.fillRect(0, 0, size, size);

  const rVal = Math.round(p.roughBase * 255);
  rCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
  rCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#c8c8c8';
  bCtx.fillRect(0, 0, size, size);

  // Subtle architectural panel variation (per 2x2 sub-panel tint & roughness)
  const cells = 4;
  const cell = size / cells;
  for (let gx = 0; gx < cells; gx++) {
    for (let gy = 0; gy < cells; gy++) {
      const rnd = hash2D(gx + 3, gy + 7) - 0.5;
      // Micro albedo tone shift (ultra subtle — pure architectural realism!)
      ctx.fillStyle = rnd > 0
        ? `rgba(255,255,255,${Math.abs(rnd) * (p.kind === 'glass' ? 0.08 : 0.055)})`
        : `rgba(0,0,0,${Math.abs(rnd) * (p.kind === 'glass' ? 0.1 : 0.07)})`;
      ctx.fillRect(gx * cell, gy * cell, cell, cell);

      // Glass panel slight micro-roughness shift for realistic sky reflection breaks
      const rv = Math.max(8, Math.min(250, Math.round((p.roughBase + rnd * p.roughVar * 2) * 255)));
      rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rCtx.fillRect(gx * cell, gy * cell, cell, cell);

      // Subtle diagonal architectural reflection shimmer on glass panels
      if (p.kind === 'glass') {
        const gGrad = ctx.createLinearGradient(gx * cell, gy * cell, (gx + 1) * cell, (gy + 1) * cell);
        gGrad.addColorStop(0, 'rgba(255,255,255,0.06)');
        gGrad.addColorStop(0.5, 'rgba(255,255,255,0.0)');
        gGrad.addColorStop(1, 'rgba(0,0,0,0.05)');
        ctx.fillStyle = gGrad;
        ctx.fillRect(gx * cell, gy * cell, cell, cell);
      }
    }
  }

  // Fine surface texture grain (concrete pores / brushed horizontal metal micro-lines)
  if (p.kind === 'metal') {
    for (let y = 0; y < size; y += 2) {
      const a = 0.012 + hash2D(y, 11) * 0.018;
      ctx.fillStyle = y % 4 === 0 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
      ctx.fillRect(0, y, size, 1);
    }
  } else if (p.kind === 'concrete') {
    for (let i = 0; i < 1600; i++) {
      const x = hash2D(i, 1.3) * size;
      const y = hash2D(i, 9.7) * size;
      const s = 1 + hash2D(i, 5.1) * 3;
      const bright = hash2D(i, 2.7) > 0.5;
      ctx.fillStyle = bright ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.04)';
      ctx.fillRect(x, y, s, s);
      bCtx.fillStyle = bright ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
      bCtx.fillRect(x, y, s, s);
    }
  }

  // Crisp recessed panel seams (prototype grid lineage, rendered photorealistically)
  ctx.lineWidth = p.kind === 'glass' ? 3.5 : 2.5;
  bCtx.lineWidth = 4;
  rCtx.lineWidth = 4;
  for (let i = 0; i <= cells; i++) {
    const pos = i * cell;
    // Shadow seam
    ctx.strokeStyle = p.seam;
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, size);
    ctx.moveTo(0, pos);
    ctx.lineTo(size, pos);
    ctx.stroke();

    // Subtle specular bevel catch-light next to seam
    ctx.strokeStyle = p.highlight;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pos + 2, 0);
    ctx.lineTo(pos + 2, size);
    ctx.moveTo(0, pos + 2);
    ctx.lineTo(size, pos + 2);
    ctx.stroke();
    ctx.lineWidth = p.kind === 'glass' ? 3.5 : 2.5;

    // Bump groove
    bCtx.strokeStyle = '#404040';
    bCtx.beginPath();
    bCtx.moveTo(pos, 0);
    bCtx.lineTo(pos, size);
    bCtx.moveTo(0, pos);
    bCtx.lineTo(size, pos);
    bCtx.stroke();

    // Seam slightly rougher than panel face
    rCtx.strokeStyle = '#d0d0d0';
    rCtx.beginPath();
    rCtx.moveTo(pos, 0);
    rCtx.lineTo(pos, size);
    rCtx.moveTo(0, pos);
    rCtx.lineTo(size, pos);
    rCtx.stroke();
  }

  // Minimalist corner tie-points (tiny architectural detail)
  ctx.fillStyle = p.tick;
  for (let gx = 0; gx < cells; gx++) {
    for (let gy = 0; gy < cells; gy++) {
      const px = gx * cell;
      const py = gy * cell;
      ctx.fillRect(px + 6, py + 6, 4, 4);
      ctx.fillRect(px + cell - 10, py + 6, 4, 4);
      ctx.fillRect(px + 6, py + cell - 10, 4, 4);
      ctx.fillRect(px + cell - 10, py + cell - 10, 4, 4);
    }
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = 4;

  return { map, roughnessMap, bumpMap };
}

/**
 * Photoreal damp architectural concrete ground slab with subtle glossy puddle patches
 * that mirror the real golden sunset / sky dome!
 */
function createFloorMaps(bg, minor, major, puddleRoughHex = '#1f1f1f', baseRoughHex = '#d4d4d4') {
  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const ctx = cCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  rCtx.fillStyle = baseRoughHex;
  rCtx.fillRect(0, 0, size, size);

  // Subtle aggregate grain
  for (let i = 0; i < 2400; i++) {
    const x = hash2D(i, 3.1) * size;
    const y = hash2D(i, 7.9) * size;
    ctx.fillStyle = hash2D(i, 2.2) > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.035)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Smooth damp sheen patches in roughnessMap (zero color clutter, pure PBR reflections!)
  for (let i = 0; i < 5; i++) {
    const px = hash2D(i, 19.3) * size;
    const py = hash2D(i, 41.7) * size;
    const rad = 55 + hash2D(i, 12.9) * 95;
    const rg = rCtx.createRadialGradient(px, py, 6, px, py, rad);
    rg.addColorStop(0, puddleRoughHex);
    rg.addColorStop(1, 'rgba(212,212,212,0)');
    rCtx.fillStyle = rg;
    rCtx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }

  // Clean subtle architectural grid joints
  ctx.strokeStyle = minor;
  ctx.lineWidth = 1.5;
  const step = size / 4;
  for (let i = 1; i < 4; i++) {
    const pos = i * step;
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, size);
    ctx.moveTo(0, pos);
    ctx.lineTo(size, pos);
    ctx.stroke();
  }

  ctx.strokeStyle = major;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(0, 0, size, size);

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(114, 114);
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(114, 114);
  roughnessMap.anisotropy = 8;

  return { map, roughnessMap };
}

export function createBallTexture(hexColor, accentHex = '#ffffff', isPlayer = false) {
  const w = 512;
  const h = 256;
  const color = new THREE.Color(hexColor);
  const accent = new THREE.Color(accentHex);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = w;
  cCanvas.height = h;
  const ctx = cCanvas.getContext('2d');

  const rCanvas = document.createElement('canvas');
  rCanvas.width = w;
  rCanvas.height = h;
  const rCtx = rCanvas.getContext('2d');

  const lightHex = `#${color.clone().lerp(new THREE.Color(0xffffff), isPlayer ? 0.16 : 0.2).getHexString()}`;
  const midHex = `#${color.getHexString()}`;
  const darkHex = `#${color.clone().multiplyScalar(0.74).getHexString()}`;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, lightHex);
  grad.addColorStop(0.5, midHex);
  grad.addColorStop(1, darkHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Satin ceramic shell roughness
  rCtx.fillStyle = '#383838';
  rCtx.fillRect(0, 0, w, h);

  const seamColor = isPlayer ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.26)';
  const shadowSeam = 'rgba(0,0,0,0.24)';

  // Equator recessed accent band
  ctx.fillStyle = shadowSeam;
  ctx.fillRect(0, h / 2 - 9, w, 18);
  ctx.fillStyle = `#${accent.getHexString()}`;
  ctx.globalAlpha = isPlayer ? 0.78 : 0.52;
  ctx.fillRect(0, h / 2 - 3, w, 6);
  ctx.globalAlpha = 1;
  rCtx.fillStyle = '#a0a0a0';
  rCtx.fillRect(0, h / 2 - 9, w, 18);

  // Crisp latitude rings
  ctx.fillStyle = seamColor;
  ctx.fillRect(0, h * 0.23, w, 2);
  ctx.fillRect(0, h * 0.77, w, 2);
  ctx.fillStyle = shadowSeam;
  ctx.fillRect(0, h * 0.23 + 2, w, 1.5);
  ctx.fillRect(0, h * 0.77 + 2, w, 1.5);

  // Meridian panel seams
  for (let i = 0; i < 4; i++) {
    const mx = (i / 4) * w;
    ctx.fillStyle = shadowSeam;
    ctx.fillRect(mx - 1.5, 0, 3, h);
    ctx.fillStyle = seamColor;
    ctx.fillRect(mx + 1.5, 0, 1.5, h);
    rCtx.fillStyle = '#999999';
    rCtx.fillRect(mx - 2, 0, 4, h);

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = isPlayer ? 0.85 : 0.6;
    ctx.fillRect(mx - 6, h / 2 - 6, 12, 12);
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = shadowSeam;
  ctx.fillRect(0, 0, w, 22);
  ctx.fillRect(0, h - 22, w, 22);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.anisotropy = 4;

  return { map, roughnessMap };
}

export class MaterialLibrary {
  constructor() {
    this.buildingSets = ARCH_PALETTES.map((p) => {
      const maps = createArchMaps(p);
      return {
        name: p.name,
        palette: p,
        baseTex: maps.map,
        roughTex: maps.roughnessMap,
        bumpTex: maps.bumpMap,
        edgeColor: new THREE.Color(p.edge),
      };
    });

    this.floorSets = {
      studio: createFloorMaps('#cfd7e1', 'rgba(15,23,42,0.06)', 'rgba(15,23,42,0.13)', '#4a4a4a', '#dedede'),
      warm: createFloorMaps('#cbbca9', 'rgba(58,42,28,0.07)', 'rgba(58,42,28,0.15)', '#2c2c2c', '#d8d8d8'),
      dark: createFloorMaps('#151a24', 'rgba(148,163,184,0.07)', 'rgba(148,163,184,0.15)', '#141414', '#b8b8b8'),
    };

    this.floorMat = new THREE.MeshStandardMaterial({
      map: this.floorSets.warm.map,
      roughnessMap: this.floorSets.warm.roughnessMap,
      roughness: 1.0,
      metalness: 0.12,
      envMapIntensity: 1.15,
    });

    this.streetStripMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.28,
    });
  }

  /**
   * World-scale-accurate PBR materials per building face so panels stay crisp & proportional.
   */
  createBuildingMaterials(set, width, height, depth, tileSize = 18) {
    const p = set.palette;
    const makeFace = (rx, ry) => {
      const repX = Math.max(0.5, rx / tileSize);
      const repY = Math.max(0.5, ry / tileSize);

      const map = set.baseTex.clone();
      map.needsUpdate = true;
      map.repeat.set(repX, repY);

      const roughnessMap = set.roughTex.clone();
      roughnessMap.needsUpdate = true;
      roughnessMap.repeat.set(repX, repY);

      const bumpMap = set.bumpTex.clone();
      bumpMap.needsUpdate = true;
      bumpMap.repeat.set(repX, repY);

      return new THREE.MeshStandardMaterial({
        map,
        roughnessMap,
        bumpMap,
        bumpScale: p.bumpScale,
        roughness: 1.0, // driven accurately by roughnessMap!
        metalness: p.metalness,
        envMapIntensity: p.envIntensity,
      });
    };

    const sideX = makeFace(depth, height);
    const sideZ = makeFace(width, height);
    const top = makeFace(width, depth);

    return [sideX, sideX, top, top, sideZ, sideZ];
  }

  setAtmosphere(mode) {
    const fs = this.floorSets[mode] || this.floorSets.warm;
    this.floorMat.map = fs.map;
    this.floorMat.roughnessMap = fs.roughnessMap;
    this.floorMat.metalness = mode === 'dark' ? 0.32 : mode === 'warm' ? 0.18 : 0.12;
    this.floorMat.envMapIntensity = mode === 'dark' ? 1.55 : mode === 'warm' ? 1.35 : 0.95;
    this.floorMat.needsUpdate = true;
  }
}
