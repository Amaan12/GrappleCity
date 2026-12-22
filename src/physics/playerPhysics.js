import * as THREE from 'three';

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _move = new THREE.Vector3();
const _springForce = new THREE.Vector3();
const _delta = new THREE.Vector3();

export const PLAYER_RADIUS = 0.72;

/**
 * Pure, deterministic SpringJoint force matching GrappleGunAI.computeSpringForce bit-for-bit.
 */
export function computeGrappleSpringForce(pos, vel, grapplePoint, initialDistance, playerCfg, outForce) {
  outForce.set(0, 0, 0);
  if (!grapplePoint || initialDistance <= 0) return;

  _delta.subVectors(grapplePoint, pos);
  const dist = _delta.length();
  if (dist < 0.0001) return;
  _delta.multiplyScalar(1 / dist);

  const maxD = initialDistance * playerCfg.maxDistanceRatio;
  const minD = initialDistance * playerCfg.minDistanceRatio;

  let stretch = 0;
  if (dist > maxD) stretch = dist - maxD;
  else if (dist < minD) stretch = dist - minD;
  else return;

  const velAlong = vel.dot(_delta);
  const massScale = Math.max(0.12, playerCfg.massScaleValue);
  const forceMag = (stretch * playerCfg.springForce - velAlong * playerCfg.damperValue) / massScale;
  outForce.copy(_delta).multiplyScalar(forceMag);
}

/**
 * Steps a single player physics state by one fixed substep `dt`.
 * Shared identically by Host authority, Guest Client-Side Prediction, and Input Replay!
 *
 * `state` shape:
 *   { position, velocity, grounded, coyoteTimer, airJumpsLeft, radius,
 *     grappleActive, grapplePoint, grappleInitDist }
 * `input` shape:
 *   { fwd: -1|0|1, right: -1|0|1, yaw: number, jump: boolean }
 */
export function stepPlayerPhysics(state, input, dt, colliders, playerCfg, physicsCfg) {
  const pos = state.position;
  const vel = state.velocity;
  const r = state.radius || PLAYER_RADIUS;

  // 0. Edge-triggered jump (checked before gravity/integration)
  if (input.jump) {
    if (state.grounded || state.coyoteTimer > 0) {
      vel.y = Math.max(vel.y, playerCfg.jumpSpeed);
      state.grounded = false;
      state.coyoteTimer = 0;
    } else if (state.airJumpsLeft > 0) {
      vel.y = Math.max(vel.y, playerCfg.jumpSpeed * 0.92);
      state.airJumpsLeft--;
    }
  }

  // 1. Gravity
  vel.y -= physicsCfg.gravity * dt;

  // 2. Camera-relative movement input
  const yaw = input.yaw || 0;
  _fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
  _right.set(Math.cos(yaw), 0, -Math.sin(yaw));
  _move.set(0, 0, 0);

  if (input.fwd > 0) _move.add(_fwd);
  else if (input.fwd < 0) _move.sub(_fwd);
  if (input.right > 0) _move.add(_right);
  else if (input.right < 0) _move.sub(_right);

  const isGrappling = Boolean(state.grappleActive);

  if (isGrappling) {
    if (_move.lengthSq() > 0) {
      _move.normalize();
      vel.addScaledVector(_move, playerCfg.airControl * 0.18 * dt);
    }
    if (input.fwd > 0) {
      const horizSpd = Math.hypot(vel.x, vel.z);
      const boost = playerCfg.grappleSwingBoost ?? 38;
      if (horizSpd > 2) {
        vel.x += (vel.x / horizSpd) * boost * dt;
        vel.z += (vel.z / horizSpd) * boost * dt;
      } else {
        vel.addScaledVector(_fwd, boost * dt);
      }
    }
  } else if (_move.lengthSq() > 0) {
    _move.normalize();
    const mult = playerCfg.accelMult ?? 1.0;
    const accel = state.grounded
      ? playerCfg.moveSpeed * 2.4 * mult
      : playerCfg.airControl * mult;
    vel.addScaledVector(_move, accel * dt);
  }

  // 3. SpringJoint grappling force
  if (isGrappling) {
    computeGrappleSpringForce(pos, vel, state.grapplePoint, state.grappleInitDist, playerCfg, _springForce);
    const maxAccel = 480;
    if (_springForce.lengthSq() > maxAccel * maxAccel) {
      _springForce.setLength(maxAccel);
    }
    vel.addScaledVector(_springForce, dt);
  }

  // 4. Speed damping & swing bleed
  if (state.grounded) {
    vel.multiplyScalar(Math.max(0, 1 - 1.85 * dt));
  } else if (isGrappling) {
    vel.multiplyScalar(Math.max(0, 1 - 0.08 * dt));
  } else {
    const horizSpd = Math.hypot(vel.x, vel.z);
    const normalSpd = 32;
    if (horizSpd > normalSpd) {
      const bleed = Math.max(normalSpd, horizSpd - 16 * dt);
      const scale = bleed / horizSpd;
      vel.x *= scale;
      vel.z *= scale;
    }
  }

  const maxSpd = 56;
  if (vel.lengthSq() > maxSpd * maxSpd) {
    vel.setLength(maxSpd);
  }

  // 5. Integrate
  pos.addScaledVector(vel, dt);

  // 6. Ground plane collision
  if (pos.y <= r) {
    pos.y = r;
    if (vel.y < 0) vel.y = 0;
    state.grounded = true;
    state.coyoteTimer = 0.14;
    state.airJumpsLeft = 1;
  } else {
    state.grounded = false;
    state.coyoteTimer = Math.max(0, state.coyoteTimer - dt);
  }

  // 7. Building Sphere vs AABB collisions
  if (colliders) {
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      const cx = Math.max(b.min.x, Math.min(pos.x, b.max.x));
      const cy = Math.max(b.min.y, Math.min(pos.y, b.max.y));
      const cz = Math.max(b.min.z, Math.min(pos.z, b.max.z));

      const dx = pos.x - cx;
      const dy = pos.y - cy;
      const dz = pos.z - cz;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < r * r) {
        if (distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;
          const nz = dz / dist;
          const pen = r - dist;
          pos.x += nx * pen;
          pos.y += ny * pen;
          pos.z += nz * pen;

          if (ny > 0.65) {
            state.grounded = true;
            state.coyoteTimer = 0.14;
            state.airJumpsLeft = 1;
          }

          const vn = vel.x * nx + vel.y * ny + vel.z * nz;
          if (vn < 0) {
            const rest = ny > 0.65 ? 0 : 0.25;
            vel.x -= (1 + rest) * vn * nx;
            vel.y -= (1 + rest) * vn * ny;
            vel.z -= (1 + rest) * vn * nz;
          }
        } else {
          pos.y = b.max.y + r;
          state.grounded = true;
        }
      }
    }
  }

  // 8. Arena boundary safety
  const maxPos = 240;
  if (Math.abs(pos.x) > maxPos) {
    pos.x = Math.sign(pos.x) * maxPos;
    vel.x *= -0.5;
  }
  if (Math.abs(pos.z) > maxPos) {
    pos.z = Math.sign(pos.z) * maxPos;
    vel.z *= -0.5;
  }
}

/**
 * Picks a street spawn position from navGraph.
 */
export function pickPlayerSpawn(navGraph, spawnIdx = 0) {
  if (!navGraph?.nodes?.length) return { x: 0, y: 14, z: 0 };
  const sorted = navGraph.nodes.slice().sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z));
  const pick = sorted[Math.min(sorted.length - 1, Math.max(0, spawnIdx % Math.min(9, sorted.length)))];
  return { x: pick.x, y: 14, z: pick.z };
}

/**
 * Authoritative Host-side representation of a connected Guest player.
 */
export class ServerPlayer {
  constructor(id, name = 'PLAYER', colorIndex = 0) {
    this.id = id;
    this.isRemote = true;
    this.name = String(name || 'PLAYER').trim().toUpperCase().slice(0, 12) || 'PLAYER';
    this.colorIndex = colorIndex;
    this.radius = PLAYER_RADIUS;

    this.position = new THREE.Vector3(0, 14, 0);
    this.velocity = new THREE.Vector3();
    this.grounded = false;
    this.coyoteTimer = 0;
    this.airJumpsLeft = 1;
    this.yaw = 0;
    this.pitch = 0.08;
    this.weapon = 'rail';

    this.grappleActive = false;
    this.grapplePoint = new THREE.Vector3();
    this.grappleInitDist = 0;

    this.hp = 100;
    this.alive = true;
    this.respawnTimer = 0;
    this.timeSinceDamage = 99;
    this.regenTickTimer = 0;
    this.kills = 0;
    this.deaths = 0;
    this.inArena = true;

    this.lastAckSeq = 0;
    this.pendingInput = { fwd: 0, right: 0, yaw: 0, jump: false };
    this._jumpQueued = false;
  }

  spawn(navGraph, spawnIdx = 0, maxHp = 100) {
    const p = pickPlayerSpawn(navGraph, spawnIdx);
    this.position.set(p.x, p.y, p.z);
    this.velocity.set(0, 0, 0);
    this.grounded = false;
    this.coyoteTimer = 0;
    this.airJumpsLeft = 1;
    this.grappleActive = false;
    this.grappleInitDist = 0;
    this.hp = maxHp;
    this.alive = true;
    this.respawnTimer = 0;
    this.timeSinceDamage = 99;
    this.regenTickTimer = 0;
  }

  applyClientInput(pkt) {
    if (!pkt) return;
    if (pkt.seq !== undefined && pkt.seq > this.lastAckSeq) {
      this.lastAckSeq = pkt.seq;
    }
    this.pendingInput.fwd = Math.max(-1, Math.min(1, Number(pkt.f) || 0));
    this.pendingInput.right = Math.max(-1, Math.min(1, Number(pkt.r) || 0));
    if (pkt.y !== undefined) {
      this.yaw = Number(pkt.y) || 0;
      this.pendingInput.yaw = this.yaw;
    }
    if (pkt.p !== undefined) this.pitch = Number(pkt.p) || 0;
    if (pkt.w) this.weapon = pkt.w;
    if (pkt.n) this.name = String(pkt.n).trim().toUpperCase().slice(0, 12) || this.name;
    if (pkt.in !== undefined) this.inArena = Boolean(pkt.in);
    if (pkt.j) this._jumpQueued = true;

    // Grapple state driven by client intent (validated range against playerCfg on latch)
    if (pkt.g && pkt.gx !== undefined) {
      const target = new THREE.Vector3(pkt.gx, pkt.gy, pkt.gz);
      const dist = this.position.distanceTo(target);
      if (dist <= 130) {
        if (!this.grappleActive) {
          this.grappleActive = true;
          this.grapplePoint.copy(target);
          this.grappleInitDist = pkt.gi > 0 ? pkt.gi : dist;
        } else {
          this.grapplePoint.copy(target);
          if (pkt.gi > 0) this.grappleInitDist = pkt.gi;
        }
      }
    } else if (pkt.g === 0) {
      this.grappleActive = false;
      this.grappleInitDist = 0;
    }
  }

  takeDamage(amount, hitDir, knockback, respawnDelay = 2.5) {
    if (!this.alive) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.timeSinceDamage = 0;
    this.regenTickTimer = 0;
    this.velocity.addScaledVector(hitDir, knockback);
    this.velocity.y += knockback * 0.28;
    if (this.hp <= 0) {
      this.alive = false;
      this.deaths++;
      this.respawnTimer = respawnDelay;
      this.grappleActive = false;
      this.grappleInitDist = 0;
      return true;
    }
    return false;
  }

  stepAuthoritative(dt, colliders, navGraph, playerCfg, physicsCfg) {
    if (!this.inArena) return;

    if (!this.alive) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.spawn(navGraph, Math.floor(Math.random() * 6), playerCfg.maxHp);
      }
      return;
    }

    // Authoritative HP regen
    this.timeSinceDamage += dt;
    if (playerCfg.regenEnabled && this.hp < playerCfg.maxHp && this.timeSinceDamage >= playerCfg.regenDelay) {
      this.regenTickTimer += dt;
      const interval = Math.max(0.1, playerCfg.regenInterval);
      if (this.regenTickTimer >= interval) {
        this.regenTickTimer -= interval;
        this.hp = Math.min(playerCfg.maxHp, this.hp + playerCfg.regenAmount);
      }
    } else {
      this.regenTickTimer = 0;
    }

    // Consume queued edge-triggered jump once; keep held movement/gravity running even if tab is backgrounded!
    const jumpThisTick = this._jumpQueued;
    this._jumpQueued = false;
    stepPlayerPhysics(
      this,
      {
        fwd: this.pendingInput.fwd,
        right: this.pendingInput.right,
        yaw: this.yaw,
        jump: jumpThisTick,
      },
      dt,
      colliders,
      playerCfg,
      physicsCfg
    );
  }

  toNetTuple() {
    const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
    return [
      this.id,
      this.name,
      r3(this.position.x),
      r3(this.position.y),
      r3(this.position.z),
      r3(this.velocity.x),
      r3(this.velocity.y),
      r3(this.velocity.z),
      r3(this.yaw),
      r3(this.pitch),
      this.grounded ? 1 : 0,
      r3(this.coyoteTimer),
      this.airJumpsLeft,
      Math.ceil(this.hp),
      this.alive && this.inArena ? 1 : 0,
      this.kills,
      this.deaths,
      this.grappleActive ? 1 : 0,
      this.grappleActive ? r3(this.grapplePoint.x) : 0,
      this.grappleActive ? r3(this.grapplePoint.y) : 0,
      this.grappleActive ? r3(this.grapplePoint.z) : 0,
      this.grappleActive ? r3(this.grappleInitDist) : 0,
      this.weapon,
      this.lastAckSeq,
    ];
  }
}
