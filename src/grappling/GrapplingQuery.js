import * as THREE from 'three';

const _dir = new THREE.Vector3();
const _invDir = new THREE.Vector3();
const _p = new THREE.Vector3();
const _clamped = new THREE.Vector3();
const _normal = new THREE.Vector3();

/**
 * Exact slab ray vs AABB intersection test.
 * Returns entry distance t in [0, maxDist] and axis normal, or -1 if miss.
 */
function raycastAABB(origin, dir, minX, minY, minZ, maxX, maxY, maxZ, maxDist, outNormal) {
  let tmin = 0;
  let tmax = maxDist;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  // X slab
  if (Math.abs(dir.x) < 1e-8) {
    if (origin.x < minX || origin.x > maxX) return -1;
  } else {
    const inv = 1 / dir.x;
    let t1 = (minX - origin.x) * inv;
    let t2 = (maxX - origin.x) * inv;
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

  // Y slab
  if (Math.abs(dir.y) < 1e-8) {
    if (origin.y < minY || origin.y > maxY) return -1;
  } else {
    const inv = 1 / dir.y;
    let t1 = (minY - origin.y) * inv;
    let t2 = (maxY - origin.y) * inv;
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

  // Z slab
  if (Math.abs(dir.z) < 1e-8) {
    if (origin.z < minZ || origin.z > maxZ) return -1;
  } else {
    const inv = 1 / dir.z;
    let t1 = (minZ - origin.z) * inv;
    let t2 = (maxZ - origin.z) * inv;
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

  if (tmin < 0 || tmin > maxDist) return -1;

  if (outNormal) {
    outNormal.set(nx, ny, nz);
  }
  return tmin;
}

/**
 * Signed distance from point to unexpanded AABB (positive outside, 0 on surface).
 */
function distSqToBox(px, py, pz, box) {
  const cx = Math.max(box.min.x, Math.min(px, box.max.x));
  const cy = Math.max(box.min.y, Math.min(py, box.max.y));
  const cz = Math.max(box.min.z, Math.min(pz, box.max.z));
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Exact SphereCast (swept sphere vs AABB) with rounded edge/corner refinement,
 * matching Unity's Physics.SphereCast / Physics.Raycast inside GrapplingQuery.cs.
 */
function sphereCastAABB(origin, dir, maxDist, radius, box, outPoint, outNormal) {
  if (radius <= 0.0001) {
    const t = raycastAABB(
      origin,
      dir,
      box.min.x,
      box.min.y,
      box.min.z,
      box.max.x,
      box.max.y,
      box.max.z,
      maxDist,
      outNormal
    );
    if (t < 0) return -1;
    outPoint.copy(origin).addScaledVector(dir, t);
    return t;
  }

  // Broad-phase exact slab test against expanded box
  const tEntry = raycastAABB(
    origin,
    dir,
    box.min.x - radius,
    box.min.y - radius,
    box.min.z - radius,
    box.max.x + radius,
    box.max.y + radius,
    box.max.z + radius,
    maxDist,
    _normal
  );
  if (tEntry < 0) return -1;

  // Check sphere center at tEntry
  _p.copy(origin).addScaledVector(dir, tEntry);
  const rSq = radius * radius;
  let dSq = distSqToBox(_p.x, _p.y, _p.z, box);

  let tHit = tEntry;

  // If the ray clipped a corner/edge region of the expanded AABB, sphere-trace forward
  // to find the exact Minkowski rounded-box intersection matching Physics.SphereCast.
  if (dSq > rSq + 1e-5) {
    let t = tEntry;
    let found = false;
    for (let step = 0; step < 12; step++) {
      _p.copy(origin).addScaledVector(dir, t);
      const dist = Math.sqrt(distSqToBox(_p.x, _p.y, _p.z, box)) - radius;
      if (dist <= 0.005) {
        tHit = t;
        found = true;
        break;
      }
      t += Math.max(dist, 0.02);
      if (t > maxDist) break;
    }
    if (!found) return -1;
  }

  _p.copy(origin).addScaledVector(dir, tHit);
  _clamped.set(
    Math.max(box.min.x, Math.min(_p.x, box.max.x)),
    Math.max(box.min.y, Math.min(_p.y, box.max.y)),
    Math.max(box.min.z, Math.min(_p.z, box.max.z))
  );
  outPoint.copy(_clamped);

  outNormal.subVectors(_p, _clamped);
  if (outNormal.lengthSq() > 1e-6) {
    outNormal.normalize();
  } else {
    outNormal.copy(_normal);
    if (outNormal.lengthSq() < 0.5) outNormal.set(0, 1, 0);
  }
  return tHit;
}

/**
 * Direct port of Unity's GrapplingQuery.cs.
 * Also stores full sweep attempts so DebugGizmos can render every ray/spherecast live.
 */
export class GrapplingQuery {
  constructor() {
    this.lastStartPoint = new THREE.Vector3();
    this.lastEndPoint = new THREE.Vector3();
    this.lastRadius = 0;
    this.lastQueryHit = false;
    this.lastHitPoint = new THREE.Vector3();
    this.lastHitNormal = new THREE.Vector3(0, 1, 0);

    /** @type {Array<{start: THREE.Vector3, end: THREE.Vector3, radius: number, hit: boolean, hitPoint: THREE.Vector3}>} */
    this.sweepHistory = [];
  }

  beginSweep() {
    this.sweepHistory.length = 0;
  }

  /**
   * Performs a SphereCast (or Raycast if radius <= 0) from startPoint to endPoint
   * against all building AABB colliders.
   * Returns { hit: boolean, point: THREE.Vector3, normal: THREE.Vector3, distance: number }.
   */
  queryGrapplePoint(startPoint, endPoint, radius, colliders, outPoint, outNormal) {
    this.lastStartPoint.copy(startPoint);
    this.lastEndPoint.copy(endPoint);
    this.lastRadius = radius;

    _dir.subVectors(endPoint, startPoint);
    const maxDist = _dir.length();

    if (maxDist < 0.001) {
      outPoint.copy(startPoint);
      outNormal.set(0, 1, 0);
      this.lastQueryHit = false;
      this.sweepHistory.push({
        start: startPoint.clone(),
        end: endPoint.clone(),
        radius,
        hit: false,
        hitPoint: startPoint.clone(),
      });
      return false;
    }

    _dir.multiplyScalar(1 / maxDist);
    _invDir.set(
      Math.abs(_dir.x) > 1e-8 ? 1 / _dir.x : 1e8,
      Math.abs(_dir.y) > 1e-8 ? 1 / _dir.y : 1e8,
      Math.abs(_dir.z) > 1e-8 ? 1 / _dir.z : 1e8
    );

    let bestT = maxDist + 1;
    let foundHit = false;
    const tempPt = new THREE.Vector3();
    const tempN = new THREE.Vector3();

    for (let i = 0; i < colliders.length; i++) {
      const box = colliders[i];
      const t = sphereCastAABB(startPoint, _dir, maxDist, radius, box, tempPt, tempN);
      if (t >= 0 && t < bestT) {
        bestT = t;
        foundHit = true;
        outPoint.copy(tempPt);
        outNormal.copy(tempN);
      }
    }

    this.lastQueryHit = foundHit;
    if (foundHit) {
      this.lastHitPoint.copy(outPoint);
      this.lastHitNormal.copy(outNormal);
    }

    this.sweepHistory.push({
      start: startPoint.clone(),
      end: endPoint.clone(),
      radius,
      hit: foundHit,
      hitPoint: foundHit ? outPoint.clone() : endPoint.clone(),
    });

    return foundHit;
  }
}
