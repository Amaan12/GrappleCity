import * as THREE from 'three';
import { SeededRandom } from '../utils/seededRandom.js';
import { MaterialLibrary } from './textures.js';

/**
 * Minimalist procedural prototype city generator with rich playable structure:
 * - Pure cuboid towers
 * - Stepped / setback towers (wider base + sleek upper tier)
 * - Portal / hole buildings (true fly-through cutouts & elevated window arches!)
 * - Combined twin towers connected by elevated skybridges across streets
 * - Corner-notched / cantilevered minimalist blocks
 *
 * Every single sub-part creates an exact matching AABB collider so raycasting,
 * grappling, shooting, and swinging through holes/under bridges all align 100%.
 */
export class CityGenerator {
  constructor(scene) {
    this.scene = scene;
    this.materials = new MaterialLibrary();
    this.group = new THREE.Group();
    this.group.name = 'CityRoot';
    this.scene.add(this.group);

    /** @type {Array<{ min: THREE.Vector3, max: THREE.Vector3, name: string }>} */
    this.buildingColliders = [];
    this.bounds = {
      totalWidth: 188,
      totalDepth: 188,
      gridWidth: 5,
      gridDepth: 5,
      buildingWidth: 20,
      buildingDepth: 20,
      streetGapX: 22,
      streetGapZ: 22,
    };

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.unitEdges = new THREE.EdgesGeometry(this.unitBox);
    this.disposableMaterials = [];
  }

  clearCity() {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      if (child.geometry && child.geometry !== this.unitBox && child.geometry !== this.unitEdges) {
        child.geometry.dispose();
      }
    }
    for (const mat of this.disposableMaterials) {
      if (mat.map) mat.map.dispose();
      mat.dispose();
    }
    this.disposableMaterials = [];
    this.buildingColliders = [];
  }

  /**
   * Helper: spawns one textured minimalist grid box + thin edge wireframe + exact AABB collider.
   */
  _addBlock(name, cx, cy, cz, w, h, d, set, edgeMat) {
    if (w < 0.5 || h < 0.5 || d < 0.5) return;
    const mats = this.materials.createBuildingMaterials(set, w, h, d, 18);
    this.disposableMaterials.push(mats[0], mats[2], mats[4]);

    const mesh = new THREE.Mesh(this.unitBox, mats);
    mesh.name = name;
    mesh.position.set(cx, cy, cz);
    mesh.scale.set(w, h, d);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);

    // Ultra-subtle architectural bevel edge glint
    const edges = new THREE.LineSegments(this.unitEdges, edgeMat);
    edges.position.set(cx, cy, cz);
    edges.scale.set(w + 0.03, h + 0.03, d + 0.03);
    this.group.add(edges);

    this.buildingColliders.push({
      name,
      min: new THREE.Vector3(cx - w / 2, cy - h / 2, cz - d / 2),
      max: new THREE.Vector3(cx + w / 2, cy + h / 2, cz + d / 2),
    });
  }

  generate(cityConfig) {
    this.clearCity();
    this.materials.setAtmosphere(cityConfig.atmosphere);

    const gridWidth = Math.max(2, Math.round(cityConfig.gridWidth));
    const gridDepth = Math.max(2, Math.round(cityConfig.gridDepth));
    const buildingWidth = Math.max(4, cityConfig.buildingWidth);
    const buildingDepth = Math.max(4, cityConfig.buildingDepth);
    const streetGapX = Math.max(6, cityConfig.streetGapX);
    const streetGapZ = Math.max(6, cityConfig.streetGapZ);
    const currentMin = Math.min(cityConfig.minHeight, cityConfig.maxHeight);
    const currentMax = Math.max(cityConfig.minHeight, cityConfig.maxHeight);
    const structured = cityConfig.structured !== false;

    const totalWidth = gridWidth * buildingWidth + (gridWidth - 1) * streetGapX;
    const totalDepth = gridDepth * buildingDepth + (gridDepth - 1) * streetGapZ;

    this.bounds = {
      totalWidth,
      totalDepth,
      gridWidth,
      gridDepth,
      buildingWidth,
      buildingDepth,
      streetGapX,
      streetGapZ,
    };

    const rng = new SeededRandom(cityConfig.seed);

    // Expansive damp concrete ground slab melting invisibly into horizon haze
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(3400, 3400),
      this.materials.floorMat
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    floor.receiveShadow = true;
    this.group.add(floor);

    if (cityConfig.showProps) {
      this._buildMinimalStreetGuides(
        gridWidth,
        gridDepth,
        buildingWidth,
        buildingDepth,
        streetGapX,
        streetGapZ,
        totalWidth,
        totalDepth
      );
    }

    // Track per-cell info so we can cleanly bridge adjacent buildings into twin structures
    const cells = Array.from({ length: gridWidth }, () => new Array(gridDepth));
    const bridged = new Set();

    // Subtle specular architectural corner edge glints (never cartoonish wireframe!)
    const edgeMats = this.materials.buildingSets.map((set) => {
      const m = new THREE.LineBasicMaterial({
        color: set.edgeColor,
        transparent: true,
        opacity: 0.22,
      });
      this.disposableMaterials.push(m);
      return m;
    });

    for (let x = 0; x < gridWidth; x++) {
      for (let z = 0; z < gridDepth; z++) {
        const posX = -totalWidth / 2 + buildingWidth / 2 + x * (buildingWidth + streetGapX);
        const posZ = -totalDepth / 2 + buildingDepth / 2 + z * (buildingDepth + streetGapZ);
        const height = rng.range(currentMin, currentMax);
        const setIdx = rng.int(this.materials.buildingSets.length);
        const set = this.materials.buildingSets[setIdx];
        const edgeMat = edgeMats[setIdx];

        cells[x][z] = { posX, posZ, height, set, edgeMat };

        if (!structured || Math.min(buildingWidth, buildingDepth) < 12 || height < 24) {
          this._addBlock(`Building_${x}_${z}`, posX, height / 2, posZ, buildingWidth, height, buildingDepth, set, edgeMat);
          continue;
        }

        const roll = rng.next();
        if (roll < 0.24) {
          // --- Portal / Hole Building (true fly-through cutout!) ---
          const axisX = rng.next() < 0.5;
          const elevatedHole = rng.next() < 0.55;
          const sillH = elevatedHole ? height * rng.range(0.28, 0.42) : 0;
          const holeH = height * rng.range(0.28, 0.36);
          const topY = sillH + holeH;
          const lintelH = Math.max(6, height - topY);

          if (axisX) {
            // Hole passes straight through along Z axis (left & right pillars along X)
            const pillarW = Math.max(3.6, buildingWidth * 0.24);
            const midOffset = buildingWidth / 2 - pillarW / 2;
            const colH = elevatedHole ? holeH : topY;
            const colCy = elevatedHole ? sillH + holeH / 2 : colH / 2;

            if (elevatedHole) {
              this._addBlock(`B_${x}_${z}_base`, posX, sillH / 2, posZ, buildingWidth, sillH, buildingDepth, set, edgeMat);
            }
            this._addBlock(`B_${x}_${z}_pL`, posX - midOffset, colCy, posZ, pillarW, colH, buildingDepth, set, edgeMat);
            this._addBlock(`B_${x}_${z}_pR`, posX + midOffset, colCy, posZ, pillarW, colH, buildingDepth, set, edgeMat);
            this._addBlock(`B_${x}_${z}_top`, posX, topY + lintelH / 2, posZ, buildingWidth, lintelH, buildingDepth, set, edgeMat);
          } else {
            // Hole passes straight through along X axis (front & back pillars along Z)
            const pillarD = Math.max(3.6, buildingDepth * 0.24);
            const midOffset = buildingDepth / 2 - pillarD / 2;
            const colH = elevatedHole ? holeH : topY;
            const colCy = elevatedHole ? sillH + holeH / 2 : colH / 2;

            if (elevatedHole) {
              this._addBlock(`B_${x}_${z}_base`, posX, sillH / 2, posZ, buildingWidth, sillH, buildingDepth, set, edgeMat);
            }
            this._addBlock(`B_${x}_${z}_pB`, posX, colCy, posZ - midOffset, buildingWidth, colH, pillarD, set, edgeMat);
            this._addBlock(`B_${x}_${z}_pF`, posX, colCy, posZ + midOffset, buildingWidth, colH, pillarD, set, edgeMat);
            this._addBlock(`B_${x}_${z}_top`, posX, topY + lintelH / 2, posZ, buildingWidth, lintelH, buildingDepth, set, edgeMat);
          }
        } else if (roll < 0.48) {
          // --- Stepped / Setback Tower (chamfered tiered silhouette) ---
          const tiers = rng.next() < 0.45 ? 3 : 2;
          if (tiers === 2) {
            const baseH = height * rng.range(0.45, 0.62);
            const topH = height - baseH;
            const shrink = rng.range(0.62, 0.78);
            this._addBlock(`B_${x}_${z}_t0`, posX, baseH / 2, posZ, buildingWidth, baseH, buildingDepth, set, edgeMat);
            this._addBlock(
              `B_${x}_${z}_t1`,
              posX,
              baseH + topH / 2,
              posZ,
              buildingWidth * shrink,
              topH,
              buildingDepth * shrink,
              set,
              edgeMat
            );
          } else {
            const h1 = height * 0.38;
            const h2 = height * 0.36;
            const h3 = height - h1 - h2;
            this._addBlock(`B_${x}_${z}_t0`, posX, h1 / 2, posZ, buildingWidth, h1, buildingDepth, set, edgeMat);
            this._addBlock(
              `B_${x}_${z}_t1`,
              posX,
              h1 + h2 / 2,
              posZ,
              buildingWidth * 0.78,
              h2,
              buildingDepth * 0.78,
              set,
              edgeMat
            );
            this._addBlock(
              `B_${x}_${z}_t2`,
              posX,
              h1 + h2 + h3 / 2,
              posZ,
              buildingWidth * 0.54,
              h3,
              buildingDepth * 0.54,
              set,
              edgeMat
            );
          }
        } else if (roll < 0.64) {
          // --- Corner-Notched / L-Cutout Architectural Tower ---
          const notchH = height * rng.range(0.42, 0.65);
          const upperH = height - notchH;
          const sideSignX = rng.next() < 0.5 ? -1 : 1;
          const sideSignZ = rng.next() < 0.5 ? -1 : 1;

          // Full lower half
          this._addBlock(`B_${x}_${z}_lo`, posX, notchH / 2, posZ, buildingWidth, notchH, buildingDepth, set, edgeMat);
          // Asymmetric stepped upper wing (creates clean walkable terrace & overhang)
          const uw = buildingWidth * rng.range(0.58, 0.76);
          const ud = buildingDepth * rng.range(0.62, 0.8);
          this._addBlock(
            `B_${x}_${z}_hi`,
            posX + sideSignX * (buildingWidth - uw) * 0.5,
            notchH + upperH / 2,
            posZ + sideSignZ * (buildingDepth - ud) * 0.5,
            uw,
            upperH,
            ud,
            set,
            edgeMat
          );
          // Crisp roof frame crown cap slab on the opposite corner
          const capW = buildingWidth * 0.24;
          this._addBlock(
            `B_${x}_${z}_fin`,
            posX - sideSignX * (buildingWidth - capW) * 0.5,
            notchH + upperH * 0.35,
            posZ,
            capW,
            upperH * 0.7,
            buildingDepth * 0.38,
            set,
            edgeMat
          );
        } else {
          // --- Classic Minimalist Cuboid ---
          this._addBlock(`Building_${x}_${z}`, posX, height / 2, posZ, buildingWidth, height, buildingDepth, set, edgeMat);
        }
      }
    }

    // --- Combine adjacent pairs into elevated Twin Bridge Towers (leaving streets open below!) ---
    if (structured) {
      for (let x = 0; x < gridWidth; x++) {
        for (let z = 0; z < gridDepth; z++) {
          const key = `${x}_${z}`;
          if (bridged.has(key)) continue;
          if (rng.next() > 0.22) continue;

          const connectX = rng.next() < 0.5;
          const nx = connectX ? x + 1 : x;
          const nz = connectX ? z : z + 1;
          if (nx >= gridWidth || nz >= gridDepth) continue;
          const nKey = `${nx}_${nz}`;
          if (bridged.has(nKey)) continue;

          const a = cells[x][z];
          const b = cells[nx][nz];
          const minTop = Math.min(a.height, b.height);
          const bridgeH = rng.range(5.5, 9.0);
          const bridgeY = minTop * rng.range(0.55, 0.78);
          if (bridgeY < 16) continue;

          const cx = (a.posX + b.posX) * 0.5;
          const cz = (a.posZ + b.posZ) * 0.5;
          const bw = connectX ? streetGapX + 0.4 : buildingWidth * rng.range(0.46, 0.64);
          const bd = connectX ? buildingDepth * rng.range(0.46, 0.64) : streetGapZ + 0.4;

          this._addBlock(`Bridge_${key}_${nKey}`, cx, bridgeY, cz, bw, bridgeH, bd, a.set, a.edgeMat);
          bridged.add(key);
          bridged.add(nKey);
        }
      }
    }
  }

  _buildMinimalStreetGuides(gridW, gridD, bW, bD, gX, gZ, totalW, totalD) {
    const dashLen = 4.5;
    const dashGap = 5.5;
    const y = 0.04;

    for (let x = 0; x < gridW - 1; x++) {
      const streetX = -totalW / 2 + (x + 1) * bW + x * gX + gX / 2;
      for (let z = -totalD / 2; z < totalD / 2; z += dashLen + dashGap) {
        const dash = new THREE.Mesh(this.unitBox, this.materials.streetStripMat);
        dash.position.set(streetX, y, z);
        dash.scale.set(0.28, 0.02, dashLen);
        this.group.add(dash);
      }
    }

    for (let z = 0; z < gridD - 1; z++) {
      const streetZ = -totalD / 2 + (z + 1) * bD + z * gZ + gZ / 2;
      for (let x = -totalW / 2; x < totalW / 2; x += dashLen + dashGap) {
        const dash = new THREE.Mesh(this.unitBox, this.materials.streetStripMat);
        dash.position.set(x, y, streetZ);
        dash.scale.set(dashLen, 0.02, 0.28);
        this.group.add(dash);
      }
    }
  }

  buildSplineCurve(pattern = 'loop', splineHeight = 38, closed = true) {
    const {
      totalWidth,
      totalDepth,
      gridWidth,
      gridDepth,
      buildingWidth,
      buildingDepth,
      streetGapX,
      streetGapZ,
    } = this.bounds;

    const streetsX = [];
    for (let x = 0; x < gridWidth - 1; x++) {
      streetsX.push(-totalWidth / 2 + (x + 1) * buildingWidth + x * streetGapX + streetGapX / 2);
    }
    const streetsZ = [];
    for (let z = 0; z < gridDepth - 1; z++) {
      streetsZ.push(-totalDepth / 2 + (z + 1) * buildingDepth + z * streetGapZ + streetGapZ / 2);
    }

    const leftX = streetsX[0] ?? 0;
    const rightX = streetsX[streetsX.length - 1] ?? 0;
    const midX = streetsX[Math.floor(streetsX.length / 2)] ?? 0;

    const backZ = streetsZ[0] ?? 0;
    const frontZ = streetsZ[streetsZ.length - 1] ?? 0;
    const midZ = streetsZ[Math.floor(streetsZ.length / 2)] ?? 0;

    const h = splineHeight;
    let pts = [];

    if (pattern === 'figure8' && streetsX.length >= 2 && streetsZ.length >= 2) {
      pts = [
        new THREE.Vector3(midX, h, frontZ),
        new THREE.Vector3(leftX, h + 2, frontZ),
        new THREE.Vector3(leftX, h, midZ),
        new THREE.Vector3(midX, h + 3, midZ),
        new THREE.Vector3(rightX, h, midZ),
        new THREE.Vector3(rightX, h + 2, backZ),
        new THREE.Vector3(midX, h, backZ),
        new THREE.Vector3(midX, h - 1, midZ),
      ];
    } else if (pattern === 'canyon') {
      const outerRight = totalWidth / 2 + Math.max(streetGapX * 0.45, 10);
      const outerFront = totalDepth / 2 + Math.max(streetGapZ * 0.45, 10);
      const outerBack = -totalDepth / 2 - Math.max(streetGapZ * 0.45, 10);
      pts = [
        new THREE.Vector3(midX, h, outerBack * 0.88),
        new THREE.Vector3(midX, h, backZ),
        new THREE.Vector3(midX, h + 2, midZ),
        new THREE.Vector3(midX, h, frontZ),
        new THREE.Vector3(midX, h, outerFront * 0.88),
        new THREE.Vector3(outerRight * 0.88, h + 1, outerFront * 0.65),
        new THREE.Vector3(rightX, h + 1, midZ),
        new THREE.Vector3(outerRight * 0.88, h + 1, outerBack * 0.65),
      ];
    } else if (pattern === 'zigzag' && streetsX.length >= 2 && streetsZ.length >= 2) {
      pts = [];
      for (let i = 0; i < streetsX.length; i++) {
        const sx = streetsX[i];
        if (i % 2 === 0) {
          pts.push(new THREE.Vector3(sx, h, backZ));
          pts.push(new THREE.Vector3(sx, h + 2, midZ));
          pts.push(new THREE.Vector3(sx, h, frontZ));
        } else {
          pts.push(new THREE.Vector3(sx, h, frontZ));
          pts.push(new THREE.Vector3(sx, h + 2, midZ));
          pts.push(new THREE.Vector3(sx, h, backZ));
        }
      }
    } else {
      const bnd = (arr, i) => arr[Math.max(0, Math.min(arr.length - 1, i))];
      if (streetsX.length >= 3 && streetsZ.length >= 3) {
        pts = [
          new THREE.Vector3(leftX, h, frontZ),
          new THREE.Vector3(leftX, h + 2, midZ),
          new THREE.Vector3(leftX, h, backZ),
          new THREE.Vector3(midX, h + 1.5, backZ),
          new THREE.Vector3(rightX, h, backZ),
          new THREE.Vector3(rightX, h + 2, midZ),
          new THREE.Vector3(rightX, h, frontZ),
          new THREE.Vector3(bnd(streetsX, streetsX.length - 2), h - 1, frontZ),
          new THREE.Vector3(midX, h + 1.5, frontZ),
        ];
      } else {
        pts = [
          new THREE.Vector3(leftX, h, frontZ),
          new THREE.Vector3(leftX, h + 2, backZ),
          new THREE.Vector3(rightX, h, backZ),
          new THREE.Vector3(rightX, h + 2, frontZ),
        ];
      }
    }

    return new THREE.CatmullRomCurve3(pts, closed, 'catmullrom', 0.35);
  }

  update() {
    // Minimalist static architecture
  }
}
