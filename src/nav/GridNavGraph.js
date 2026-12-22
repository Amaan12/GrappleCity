import * as THREE from 'three';

/**
 * Exact slab raycast vs AABB segment test.
 * Returns normalized fraction t in [0, 1] and optional hit point/normal, or -1 on miss.
 */
export function raycastSegmentAABB(ax, ay, az, bx, by, bz, box, outPoint = null, outNormal = null) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;

  let tmin = 0;
  let tmax = 1;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  if (Math.abs(dx) < 1e-8) {
    if (ax < box.min.x || ax > box.max.x) return -1;
  } else {
    const inv = 1 / dx;
    let t1 = (box.min.x - ax) * inv;
    let t2 = (box.max.x - ax) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = s;
      ny = 0;
      nz = 0;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }

  if (Math.abs(dy) < 1e-8) {
    if (ay < box.min.y || ay > box.max.y) return -1;
  } else {
    const inv = 1 / dy;
    let t1 = (box.min.y - ay) * inv;
    let t2 = (box.max.y - ay) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = 0;
      ny = s;
      nz = 0;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }

  if (Math.abs(dz) < 1e-8) {
    if (az < box.min.z || az > box.max.z) return -1;
  } else {
    const inv = 1 / dz;
    let t1 = (box.min.z - az) * inv;
    let t2 = (box.max.z - az) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = 0;
      ny = 0;
      nz = s;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }

  if (tmin < 0 || tmin > 1) return -1;

  if (outPoint) {
    outPoint.set(ax + dx * tmin, ay + dy * tmin, az + dz * tmin);
  }
  if (outNormal) {
    outNormal.set(nx, ny, nz);
  }
  return tmin;
}

/**
 * Raycasts a segment [a -> b] against all building AABBs.
 * Returns closest hit object { t, point, normal } or null.
 */
export function raycastWorld(a, b, colliders, outPoint = null, outNormal = null) {
  let bestT = 2;
  let found = false;
  const tp = outPoint || new THREE.Vector3();
  const tn = outNormal || new THREE.Vector3();
  const tmpP = new THREE.Vector3();
  const tmpN = new THREE.Vector3();

  for (let i = 0; i < colliders.length; i++) {
    const t = raycastSegmentAABB(a.x, a.y, a.z, b.x, b.y, b.z, colliders[i], tmpP, tmpN);
    if (t >= 0 && t < bestT) {
      bestT = t;
      found = true;
      tp.copy(tmpP);
      tn.copy(tmpN);
    }
  }
  if (!found) return null;
  return { t: bestT, point: tp, normal: tn };
}

/**
 * Returns true if there is an unobstructed line of sight between points a and b.
 */
export function hasLineOfSight(a, b, colliders) {
  for (let i = 0; i < colliders.length; i++) {
    const t = raycastSegmentAABB(a.x, a.y, a.z, b.x, b.y, b.z, colliders[i]);
    if (t >= 0 && t < 0.999) return false;
  }
  return true;
}

/**
 * Grid navigation graph & A* pathfinder built directly from the procedural city's
 * street intersections (including the outer perimeter ring so bots never dead-end).
 * Generates smooth CatmullRomCurve3 paths with gradual vertical height ramping.
 */
export class GridNavGraph {
  constructor() {
    /** @type {Array<{id:number, gx:number, gz:number, x:number, z:number, neighbors:number[]}>} */
    this.nodes = [];
    this.cols = 0;
    this.rows = 0;
    this.maxBuildingHeight = 60;
  }

  build(bounds, maxHeight = 60) {
    this.nodes = [];
    this.maxBuildingHeight = maxHeight;

    const {
      totalWidth,
      totalDepth,
      gridWidth,
      gridDepth,
      buildingWidth,
      buildingDepth,
      streetGapX,
      streetGapZ,
    } = bounds;

    // Street X coordinates including left & right outer perimeter streets
    const xs = [];
    xs.push(-totalWidth / 2 - Math.max(streetGapX * 0.5, 10));
    for (let x = 0; x < gridWidth - 1; x++) {
      xs.push(-totalWidth / 2 + (x + 1) * buildingWidth + x * streetGapX + streetGapX / 2);
    }
    xs.push(totalWidth / 2 + Math.max(streetGapX * 0.5, 10));

    // Street Z coordinates including back & front outer perimeter streets
    const zs = [];
    zs.push(-totalDepth / 2 - Math.max(streetGapZ * 0.5, 10));
    for (let z = 0; z < gridDepth - 1; z++) {
      zs.push(-totalDepth / 2 + (z + 1) * buildingDepth + z * streetGapZ + streetGapZ / 2);
    }
    zs.push(totalDepth / 2 + Math.max(streetGapZ * 0.5, 10));

    this.cols = xs.length;
    this.rows = zs.length;

    const idx = (gx, gz) => gx * this.rows + gz;

    for (let gx = 0; gx < this.cols; gx++) {
      for (let gz = 0; gz < this.rows; gz++) {
        const neighbors = [];
        if (gx > 0) neighbors.push(idx(gx - 1, gz));
        if (gx < this.cols - 1) neighbors.push(idx(gx + 1, gz));
        if (gz > 0) neighbors.push(idx(gx, gz - 1));
        if (gz < this.rows - 1) neighbors.push(idx(gx, gz + 1));

        this.nodes.push({
          id: idx(gx, gz),
          gx,
          gz,
          x: xs[gx],
          z: zs[gz],
          neighbors,
        });
      }
    }
  }

  findNearestNode(x, z) {
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const dx = n.x - x;
      const dz = n.z - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return best;
  }

  /**
   * Returns a spawn node reasonably far from the player so respawning bots feel fair.
   */
  pickRespawnNode(avoidPos, minDist = 65) {
    if (this.nodes.length === 0) return { x: 0, z: 0 };
    const candidates = [];
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const d = Math.hypot(n.x - avoidPos.x, n.z - avoidPos.z);
      if (d >= minDist) candidates.push(n);
    }
    const pool = candidates.length > 0 ? candidates : this.nodes;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /**
   * A* pathfinding on the street intersection grid.
   * Returns an array of street intersection nodes from start to goal.
   */
  findNodePath(startPos, goalPos) {
    if (this.nodes.length === 0) return [];
    const start = this.findNearestNode(startPos.x, startPos.z);
    const goal = this.findNearestNode(goalPos.x, goalPos.z);
    if (!start || !goal) return [];
    if (start.id === goal.id) return [start];

    const nCount = this.nodes.length;
    const gScore = new Float32Array(nCount).fill(Infinity);
    const fScore = new Float32Array(nCount).fill(Infinity);
    const cameFrom = new Int32Array(nCount).fill(-1);
    const inOpen = new Uint8Array(nCount);
    const closed = new Uint8Array(nCount);

    const openList = [start.id];
    inOpen[start.id] = 1;
    gScore[start.id] = 0;
    fScore[start.id] = Math.abs(start.x - goal.x) + Math.abs(start.z - goal.z);

    while (openList.length > 0) {
      // Pick lowest fScore (grid is tiny, <100 nodes, so linear scan is blazing fast)
      let bestIdx = 0;
      let bestF = fScore[openList[0]];
      for (let i = 1; i < openList.length; i++) {
        const f = fScore[openList[i]];
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }

      const currentId = openList[bestIdx];
      if (currentId === goal.id) {
        const path = [];
        let cur = currentId;
        while (cur !== -1) {
          path.push(this.nodes[cur]);
          cur = cameFrom[cur];
        }
        path.reverse();
        return path;
      }

      openList.splice(bestIdx, 1);
      inOpen[currentId] = 0;
      closed[currentId] = 1;

      const curNode = this.nodes[currentId];
      for (let i = 0; i < curNode.neighbors.length; i++) {
        const nid = curNode.neighbors[i];
        if (closed[nid]) continue;
        const nb = this.nodes[nid];
        const stepCost = Math.hypot(nb.x - curNode.x, nb.z - curNode.z);
        const tentative = gScore[currentId] + stepCost;
        if (tentative < gScore[nid]) {
          cameFrom[nid] = currentId;
          gScore[nid] = tentative;
          fScore[nid] = tentative + Math.abs(nb.x - goal.x) + Math.abs(nb.z - goal.z);
          if (!inOpen[nid]) {
            openList.push(nid);
            inOpen[nid] = 1;
          }
        }
      }
    }

    return [start, goal];
  }

  /**
   * Builds a smooth CatmullRomCurve3 along the A* street path from botPos to goalPos,
   * ramping Y gently from botHeight toward goalHeight so GrapplerAI swings vertically
   * without snapping.
   */
  buildPathCurve(botPos, botHeight, goalPos, goalHeight, colliders = null) {
    const waypoints = [];

    // Direct short line if bot has clear LOS and is close to the player
    const distXZ = Math.hypot(goalPos.x - botPos.x, goalPos.z - botPos.z);
    const directLOS =
      distXZ < 55 &&
      colliders &&
      hasLineOfSight(
        new THREE.Vector3(botPos.x, botHeight, botPos.z),
        new THREE.Vector3(goalPos.x, goalHeight, goalPos.z),
        colliders
      );

    if (directLOS) {
      waypoints.push(new THREE.Vector3(botPos.x, botHeight, botPos.z));
      waypoints.push(
        new THREE.Vector3(
          (botPos.x + goalPos.x) * 0.5,
          (botHeight + goalHeight) * 0.5,
          (botPos.z + goalPos.z) * 0.5
        )
      );
      waypoints.push(new THREE.Vector3(goalPos.x, goalHeight, goalPos.z));
    } else {
      const nodes = this.findNodePath(botPos, goalPos);
      const rawXZ = [{ x: botPos.x, z: botPos.z }];

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        // Skip first node if bot is already practically on top of it
        if (i === 0 && Math.hypot(n.x - botPos.x, n.z - botPos.z) < 6) continue;
        rawXZ.push({ x: n.x, z: n.z });
      }
      if (Math.hypot(goalPos.x - rawXZ[rawXZ.length - 1].x, goalPos.z - rawXZ[rawXZ.length - 1].z) > 4) {
        rawXZ.push({ x: goalPos.x, z: goalPos.z });
      }

      const count = rawXZ.length;
      if (count < 2) {
        rawXZ.push({ x: goalPos.x + 1, z: goalPos.z });
      }
      for (let i = 0; i < rawXZ.length; i++) {
        const t = rawXZ.length > 1 ? i / (rawXZ.length - 1) : 1;
        // Blend smoothly from botHeight toward goalHeight along the street path
        const y = botHeight + (goalHeight - botHeight) * Math.min(1, t * 1.15);
        waypoints.push(new THREE.Vector3(rawXZ[i].x, y, rawXZ[i].z));
      }
    }

    // Guarantee at least 2 distinct points for CatmullRomCurve3
    if (waypoints.length < 2) {
      waypoints.push(new THREE.Vector3(goalPos.x + 0.5, goalHeight, goalPos.z + 0.5));
    }

    return new THREE.CatmullRomCurve3(waypoints, false, 'catmullrom', 0.25);
  }
}
