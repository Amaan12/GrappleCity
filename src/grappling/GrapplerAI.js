import * as THREE from 'three';
import { GrapplingQuery } from './GrapplingQuery.js';
import { GrappleGunAI } from './GrappleGunAI.js';
import { GrapplingRopeAI } from './GrapplingRopeAI.js';
import { hasLineOfSight } from '../nav/GridNavGraph.js';
import { createBallTexture } from '../city/textures.js';

/**
 * Helper to find the nearest point parameter t in [0, 1] on a pre-sampled CatmullRomCurve3.
 */
export function buildSplineSampler(curve, samples = 120) {
  const length = curve.getLength();
  const points = new Array(samples + 1);
  const tangents = new Array(samples + 1);
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    points[i] = curve.getPointAt(t);
    tangents[i] = curve.getTangentAt(t).normalize();
  }
  return { curve, length, samples, points, tangents };
}

function getNearestSplineSample(sampler, worldPos, outNearest, outTangent) {
  const { points, samples, curve } = sampler;
  let bestIdx = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i <= samples; i++) {
    const dSq = points[i].distanceToSquared(worldPos);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  const step = 1 / samples;
  if (curve.closed) {
    const tMid = bestIdx * step;
    outNearest.copy(points[bestIdx]);
    let bestT = tMid;
    let refineBest = bestDistSq;
    for (let k = -4; k <= 4; k++) {
      let cand = (((tMid + (k / 4) * step) % 1) + 1) % 1;
      const p = curve.getPointAt(cand);
      const d = p.distanceToSquared(worldPos);
      if (d < refineBest) {
        refineBest = d;
        bestT = cand;
        outNearest.copy(p);
      }
    }
    curve.getTangentAt(bestT, outTangent).normalize();
    return bestT;
  } else {
    const tLow = Math.max(0, bestIdx * step - step);
    const tHigh = Math.min(1, bestIdx * step + step);
    let bestT = bestIdx * step;
    let refineBest = bestDistSq;
    outNearest.copy(points[bestIdx]);
    for (let k = 0; k <= 6; k++) {
      const cand = tLow + (tHigh - tLow) * (k / 6);
      const p = curve.getPointAt(cand);
      const d = p.distanceToSquared(worldPos);
      if (d < refineBest) {
        refineBest = d;
        bestT = cand;
        outNearest.copy(p);
      }
    }
    curve.getTangentAt(bestT, outTangent).normalize();
    return bestT;
  }
}

/**
 * Port of Unity's GrapplerAI.cs upgraded with:
 * - Pure minimalist smooth sphere
 * - Dynamic A* grid pathfinding chase mode (generates personal CatmullRomCurve3 path to player!)
 * - Smooth vertical height adjustment (climbs/descends slowly, never snaps)
 * - Line-of-sight projectile shooting
 * - HP, damage, knockback, death, and timed respawn
 */
export class GrapplerAI {
  constructor(scene, index, palette) {
    this.scene = scene;
    this.index = index;
    this.palette = palette;
    this.radius = 0.65;

    // Physics state (Rigidbody equivalent: mass = 1)
    this.position = new THREE.Vector3();
    this.prevPosition = new THREE.Vector3();
    this.renderPosition = new THREE.Vector3();
    this.velocity = new THREE.Vector3();

    // AI state
    this.swingingRight = index % 2 === 0;
    this.swingTimer = 0;
    this.isHoldingEnd = false;
    this._stallTimer = 0;

    // Chase / combat / smooth-height state
    this.alive = true;
    this.hp = 100;
    this.respawnTimer = 0;
    this.currentHeight = 30;
    this.repathTimer = Math.random() * 0.25;
    this.fireTimer = 0.6 + Math.random() * 0.8;
    this.meleeTimer = 0.4;
    this.swordSwingAge = -1;
    this.swordSwingDir = 1;
    this.personalSampler = null;
    this.hitFlashTimer = 0;
    this.visualOffset = new THREE.Vector3();
    this.predictedHitUntil = 0;
    this.lastHitSeq = 0;
    this.lastAppliedHitSeq = 0;

    // Smart AI personality per bot (flank side, strafe cadence, dodge cooldown, rusher role)
    this.isRusher = index % 3 === 0;
    this.strafeDir = index % 2 === 0 ? 1 : -1;
    this.strafeFlipTimer = 1.6 + Math.random() * 2.4;
    this.preferredRange = this.isRusher ? 7 : 20 + (index % 3) * 8;
    this.dodgeTimer = 0;
    this.hasLOS = false;
    this.distToPlayer = 999;
    this._flankGoal = new THREE.Vector3();
    this._strafeVec = new THREE.Vector3();
    this._dodgeVec = new THREE.Vector3();
    this._lastClosestWallCheck = new THREE.Vector3();

    // Debug coordinates
    this.debugClosestPoint = new THREE.Vector3();
    this.debugLookaheadPoint = new THREE.Vector3();
    this.debugDesiredPoint = new THREE.Vector3();
    this.debugTangent = new THREE.Vector3(0, 0, 1);
    this.debugPlaneUp = new THREE.Vector3(0, 1, 0);
    this.debugPlaneSide = new THREE.Vector3(1, 0, 0);

    // Visual minimalist photoreal clearcoat ceramic sphere rig
    this._ballTex = createBallTexture(palette.primary, '#ffffff', false);
    this.material = new THREE.MeshPhysicalMaterial({
      map: this._ballTex.map,
      roughnessMap: this._ballTex.roughnessMap,
      roughness: 0.4,
      metalness: 0.12,
      clearcoat: 0.68,
      clearcoatRoughness: 0.15,
      envMapIntensity: 1.3,
      emissive: 0x000000,
      emissiveIntensity: 0,
    });
    this.root = this._createBotMesh();
    this.root.userData.botIndex = index;
    this.root.traverse((obj) => {
      obj.userData.botIndex = index;
    });
    this.scene.add(this.root);

    // Subsystems
    this.grapplingQuery = new GrapplingQuery();
    this.grappleGun = new GrappleGunAI(this.gunTip);
    this.ropeVisual = new GrapplingRopeAI(this.scene, this.grappleGun, palette.rope);

    // Scratch vectors
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._tangent = new THREE.Vector3();
    this._closestPt = new THREE.Vector3();
    this._targetWorldPos = new THREE.Vector3();
    this._planeUp = new THREE.Vector3();
    this._planeSide = new THREE.Vector3();
    this._startPt = new THREE.Vector3();
    this._endPt = new THREE.Vector3();
    this._hitPt = new THREE.Vector3();
    this._hitNrm = new THREE.Vector3();
    this._toPlayer = new THREE.Vector3();
    this._springForce = new THREE.Vector3();
    this._proj = new THREE.Vector3();
    this._shootDir = new THREE.Vector3();
    this._aimPos = new THREE.Vector3();
  }

  _createBotMesh() {
    const group = new THREE.Group();
    this.ballMesh = new THREE.Mesh(new THREE.SphereGeometry(this.radius, 28, 20), this.material);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    group.add(this.ballMesh);

    this.gunTip = new THREE.Object3D();
    this.gunTip.position.set(0, 0, 0);
    group.add(this.gunTip);

    // Minimalist bot melee slash arc (colored to match the bot!)
    this.swordPivot = new THREE.Group();
    this.swordPivot.visible = false;
    const bladeGeo = new THREE.BoxGeometry(0.11, 0.045, 4.4);
    bladeGeo.translate(0, 0, 2.5);
    this.swordBlade = new THREE.Mesh(
      bladeGeo,
      new THREE.MeshBasicMaterial({ color: this.palette.primary, transparent: true, opacity: 0.95 })
    );
    const arcGeo = new THREE.RingGeometry(1.5, 4.6, 20, 1, -Math.PI * 0.42, Math.PI * 0.84);
    arcGeo.rotateX(-Math.PI / 2);
    arcGeo.rotateY(-Math.PI / 2);
    this.swordArc = new THREE.Mesh(
      arcGeo,
      new THREE.MeshBasicMaterial({
        color: this.palette.primary,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      })
    );
    this.swordPivot.add(this.swordBlade, this.swordArc);
    this.scene.add(this.swordPivot);
    return group;
  }

  spawnOnSpline(sampler, tNorm, maxHp = 100) {
    this.alive = true;
    this.hp = maxHp;
    this.respawnTimer = 0;
    this.root.visible = true;
    this.grappleGun.stopGrapple();

    const t = ((tNorm % 1) + 1) % 1;
    const p = sampler.curve.getPointAt(t);
    const tang = sampler.curve.getTangentAt(t).normalize();

    this.position.copy(p);
    this.position.y += 1.5;
    this.prevPosition.copy(this.position);
    this.renderPosition.copy(this.position);
    this.currentHeight = this.position.y;
    this.velocity.copy(tang).multiplyScalar(14);
    this.swingTimer = 0;
    this.isHoldingEnd = false;
    this._stallTimer = 0;
    this.personalSampler = null;
    this.root.position.copy(this.position);
    this.grapplingQuery.beginSweep();
  }

  spawnForChase(navGraph, avoidPos, config) {
    const node = navGraph.pickRespawnNode(avoidPos, 62);
    this.alive = true;
    this.hp = config.ai.maxHp;
    this.respawnTimer = 0;
    this.root.visible = true;
    this.grappleGun.stopGrapple();

      const startH = Math.max(14, Math.min(config.city.maxHeight * 0.68, avoidPos.y + 4));
    this.position.set(node.x, startH, node.z);
    this.prevPosition.copy(this.position);
    this.renderPosition.copy(this.position);
    this.currentHeight = startH;
    this.velocity.set(0, 0, 0);
    this.swingTimer = 0;
    this.isHoldingEnd = false;
    this._stallTimer = 0;
    this.repathTimer = 0;
    this.fireTimer = 0.7 + Math.random() * 0.9;
    this.meleeTimer = 0.4;
    this.swordSwingAge = -1;
    this.swordPivot.visible = false;
    this.personalSampler = null;
    this.root.position.copy(this.position);
    this.grapplingQuery.beginSweep();
  }

  setSelected() {
    // Pure minimalist sphere — no ring around the ball
  }

  takeDamage(amount, hitDir, knockback) {
    if (!this.alive) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.velocity.addScaledVector(hitDir, knockback);
    this.velocity.y += knockback * 0.25;
    this.hitFlashTimer = 0.1;

    if (this.hp <= 0) {
      this.alive = false;
      this.grappleGun.stopGrapple();
      this.root.visible = false;
      this.swordPivot.visible = false;
      this.swordSwingAge = -1;
      this.grapplingQuery.beginSweep();
      this.personalSampler = null;
      return true;
    }
    return false;
  }

  /**
   * Client-side prediction for Guest hits on a bot (0ms knockback, flash, HP & kill response).
   * Stamps predictedHitUntil so stale in-flight snapshots don't undo the hit before Host acks.
   */
  predictDamage(amount, hitDir, knockback, hitSeq, holdMs = 380) {
    if (!this.alive) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.velocity.addScaledVector(hitDir, knockback);
    this.velocity.y += knockback * 0.25;
    this.hitFlashTimer = 0.1;
    this.predictedHitUntil = performance.now() + holdMs;
    this.lastHitSeq = hitSeq;

    if (this.hp <= 0) {
      this.alive = false;
      this.grappleGun.stopGrapple();
      this.root.visible = false;
      this.swordPivot.visible = false;
      this.swordSwingAge = -1;
      return true;
    }
    return false;
  }

  /**
   * Compact network snapshot state for Host -> Guest bot synchronization.
   */
  getNetState() {
    const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
    const g = this.grappleGun.isGrappling();
    const gp = g ? this.grappleGun.getGrapplePoint() : null;
    return [
      r3(this.position.x),
      r3(this.position.y),
      r3(this.position.z),
      r3(this.velocity.x),
      r3(this.velocity.y),
      r3(this.velocity.z),
      this.alive ? 1 : 0,
      Math.ceil(this.hp),
      g ? 1 : 0,
      g ? r3(gp.x) : 0,
      g ? r3(gp.y) : 0,
      g ? r3(gp.z) : 0,
      g ? r3(this.grappleGun.initialDistance) : 0,
      this.lastAppliedHitSeq || 0,
    ];
  }

  /**
   * Reconciles a Host snapshot onto a Guest's 120Hz predicted bot without visual snapping or ticking.
   */
  applyNetState(s, maxHp = 100, physicsConfig = null, halfRttSec = 0) {
    if (!s || s.length < 9) return;
    const now = performance.now();
    const wasAlive = this.alive;
    const serverAlive = Boolean(s[6]);
    const serverHp = Math.min(maxHp, s[7]);
    const holdPredicted = now < this.predictedHitUntil;

    if (!holdPredicted) {
      this.alive = serverAlive;
      this.hp = serverHp;
      this.root.visible = this.alive;
    } else if (!serverAlive && this.alive) {
      // Server confirmed death sooner than predicted
      this.alive = false;
      this.hp = 0;
      this.root.visible = false;
    }

    if (!this.alive) {
      if (wasAlive) {
        this.grappleGun.stopGrapple();
        this.swordPivot.visible = false;
        this.visualOffset.set(0, 0, 0);
      }
      return;
    }

    // Half-RTT forward extrapolation so Guest predicts the Host's current instant
    const ext = Math.max(0, Math.min(0.12, halfRttSec));
    const svx = s[3];
    const svy = s[4];
    const svz = s[5];
    const tx = s[0] + svx * ext;
    const ty = s[1] + svy * ext;
    const tz = s[2] + svz * ext;

    if (!wasAlive) {
      this.position.set(tx, ty, tz);
      this.prevPosition.copy(this.position);
      this.renderPosition.copy(this.position);
      this.velocity.set(svx, svy, svz);
      this.visualOffset.set(0, 0, 0);
    } else {
      const ex = tx - this.position.x;
      const ey = ty - this.position.y;
      const ez = tz - this.position.z;
      const errSq = ex * ex + ey * ey + ez * ez;

      if (errSq > 26 * 26) {
        // Respawn or huge warp -> hard snap
        this.position.set(tx, ty, tz);
        this.prevPosition.copy(this.position);
        this.renderPosition.copy(this.position);
        this.velocity.set(svx, svy, svz);
        this.visualOffset.set(0, 0, 0);
      } else if (!holdPredicted) {
        // Soft physics blend + visualOffset compensation so rendered ball NEVER ticks!
        const oldX = this.position.x + this.visualOffset.x;
        const oldY = this.position.y + this.visualOffset.y;
        const oldZ = this.position.z + this.visualOffset.z;

        const errLen = Math.sqrt(errSq);
        const posBlend = errLen > 6 ? 0.45 : errLen > 1.5 ? 0.28 : 0.16;
        this.position.x += ex * posBlend;
        this.position.y += ey * posBlend;
        this.position.z += ez * posBlend;
        this.prevPosition.x += ex * posBlend;
        this.prevPosition.y += ey * posBlend;
        this.prevPosition.z += ez * posBlend;

        const velBlend = errLen > 6 ? 0.65 : 0.35;
        this.velocity.x += (svx - this.velocity.x) * velBlend;
        this.velocity.y += (svy - this.velocity.y) * velBlend;
        this.velocity.z += (svz - this.velocity.z) * velBlend;

        // Keep visual continuity identical on the frame the packet arrives
        this.visualOffset.set(
          oldX - this.position.x,
          oldY - this.position.y,
          oldZ - this.position.z
        );
        if (this.visualOffset.lengthSq() > 14 * 14) {
          this.visualOffset.setLength(14);
        }
      }
    }

    if (s[8]) {
      this._hitPt.set(s[9], s[10], s[11]);
      const pCfg = physicsConfig || { maxDistanceRatio: 0.725, minDistanceRatio: 0.2 };
      if (!this.grappleGun.isGrappling()) {
        this.grappleGun.startGrapple(this.position, this._hitPt, this._worldUp, pCfg);
      } else {
        this.grappleGun.grapplePoint.copy(this._hitPt);
      }
      if (s[12] > 0) {
        this.grappleGun.initialDistance = s[12];
      }
    } else if (this.grappleGun.isGrappling()) {
      this.grappleGun.stopGrapple();
    }
  }

  /**
   * 120 Hz client-side physics prediction for Guests between Host snapshots.
   * Uses the exact same gravity, SpringJoint grapple pendulum, damping, and wall collisions!
   */
  stepPredictedPhysics(dt, colliders, config) {
    if (!this.alive) return;

    this.velocity.y -= config.physics.gravity * dt;

    if (this.grappleGun.isGrappling()) {
      this.grappleGun.computeSpringForce(this.position, this.velocity, config.physics, this._springForce);
      const maxAccel = 450;
      if (this._springForce.lengthSq() > maxAccel * maxAccel) {
        this._springForce.setLength(maxAccel);
      }
      this.velocity.addScaledVector(this._springForce, dt);
    }

    const dampFactor = Math.max(0, 1 - config.physics.linearDamping * dt);
    this.velocity.multiplyScalar(dampFactor);

    const maxSpeed = 48;
    const spdSq = this.velocity.lengthSq();
    if (spdSq > maxSpeed * maxSpeed) {
      this.velocity.multiplyScalar(maxSpeed / Math.sqrt(spdSq));
    }

    this.position.addScaledVector(this.velocity, dt);

    if (this.position.y < this.radius + 0.05) {
      this.position.y = this.radius + 0.05;
      if (this.velocity.y < 0) this.velocity.y *= -0.4;
    }

    if (config.physics.enableCollision && colliders) {
      this._resolveBuildingCollisions(colliders);
    }
  }

  triggerRemoteSword(pos, dir) {
    this.swordSwingAge = 0;
    this.swordSwingDir = -this.swordSwingDir;
    this.swordPivot.position.set(pos.x, pos.y, pos.z);
    this._aimPos.set(pos.x + dir.x, pos.y + dir.y, pos.z + dir.z);
    this.swordPivot.lookAt(this._aimPos);
    this.swordPivot.rotateZ(this.swordSwingDir > 0 ? 0.35 : -0.35);
    this.swordPivot.visible = true;
  }

  /**
   * AI decision update (supports both 'chase' A* pathfinding mode and 'spline' demo mode).
   * In multiplayer, `player` can be an array of target player objects; bots pick the nearest alive one!
   */
  updateAI(dt, sharedSampler, navGraph, colliders, playerOrList, projectiles, config, combatCallbacks = null) {
    const isChase = config.sim.mode === 'chase';
    let player = null;
    if (Array.isArray(playerOrList)) {
      let bestDistSq = Infinity;
      for (let i = 0; i < playerOrList.length; i++) {
        const cand = playerOrList[i];
        if (!cand || !cand.alive) continue;
        const dSq = this.position.distanceToSquared(cand.position);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          player = cand;
        }
      }
      if (!player && playerOrList.length > 0) player = playerOrList[0];
    } else {
      player = playerOrList;
    }

    // Handle death & timed respawn
    if (!this.alive) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        if (isChase && player) {
          this.spawnForChase(navGraph, player.position, config);
        } else {
          this.spawnOnSpline(sharedSampler, this.index / Math.max(1, config.sim.botCount), config.ai.maxHp);
        }
      }
      return;
    }

    // Subtle brief white emissive hit-flash when shot
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      this.material.emissive.setHex(0xffffff);
      this.material.emissiveIntensity = 0.65 * Math.max(0, this.hitFlashTimer / 0.1);
    } else {
      this.material.emissiveIntensity = 0;
    }

    let activeSampler = sharedSampler;
    let isClosed = sharedSampler.curve.closed || config.sim.loopSpline;

    if (isChase && player && navGraph) {
      this.distToPlayer = this.position.distanceTo(player.position);
      this.hasLOS = player.alive && hasLineOfSight(this.position, player.position, colliders);

      // Smooth gradual height adjustment toward player's Y (NO instant snapping!)
      // Rushers match player's exact Y to slash; ranged bots hover slightly above for cleaner shots
      const minH = 8;
      const maxH = Math.max(20, (navGraph.maxBuildingHeight || 60) + 2);
      const heightBias = this.isRusher ? 0.5 : 5.5;
      const targetH = Math.max(minH, Math.min(maxH, player.position.y + heightBias));
      const maxDeltaH = config.ai.climbSpeed * dt;
      const diffH = targetH - this.currentHeight;
      if (Math.abs(diffH) <= maxDeltaH) {
        this.currentHeight = targetH;
      } else {
        this.currentHeight += Math.sign(diffH) * maxDeltaH;
      }

      // Flip strafe direction periodically so bots don't circle predictably forever
      this.strafeFlipTimer -= dt;
      if (this.strafeFlipTimer <= 0) {
        this.strafeDir = -this.strafeDir;
        this.strafeFlipTimer = 1.4 + Math.random() * 2.2;
      }

      // Incoming bullet dodge removed — bots move strictly via grappling physics!

      // Periodically run A* grid pathfinding with per-bot flanking spread so bots swing down different streets
      this.repathTimer -= dt;
      if (this.repathTimer <= 0 || !this.personalSampler) {
        this.repathTimer = config.ai.repathInterval * (0.85 + Math.random() * 0.3);
        this._flankGoal.copy(player.position);
        const spread = config.ai.flankSpread || 0;
        if (spread > 1 && this.distToPlayer > 34) {
          const flankAngle = (this.index * 2.094) + (Math.sin(performance.now() * 0.0004 + this.index) * 0.5);
          this._flankGoal.x += Math.cos(flankAngle) * spread;
          this._flankGoal.z += Math.sin(flankAngle) * spread;
        }
        const curve = navGraph.buildPathCurve(
          this.position,
          this.currentHeight,
          this._flankGoal,
          targetH,
          colliders
        );
        this.personalSampler = buildSplineSampler(curve, 64);
      }

      activeSampler = this.personalSampler;
      isClosed = false;

      // Shoot or melee player when in range with clear line of sight
      this._updateCombat(dt, player, colliders, projectiles, config, combatCallbacks);
    }

    if (!activeSampler || activeSampler.length < 0.1) return;

    // 1. Locate closest point on active spline
    const tClosest = getNearestSplineSample(
      activeSampler,
      this.position,
      this._closestPt,
      this._tangent
    );
    const closestDist = tClosest * activeSampler.length;
    this.debugClosestPoint.copy(this._closestPt);

    // 2. Normal swinging behavior (in chase mode we never "hold end" — bots keep hunting!)
    const isNearEnd = !isClosed && !isChase && closestDist >= activeSampler.length - 2.5;

    if (isNearEnd) {
      this._handleEndBehavior(activeSampler, colliders, config);
    } else {
      this.isHoldingEnd = false;
      this._handleNormalBehavior(dt, closestDist, activeSampler.length, isClosed, activeSampler, colliders, config);
    }
  }

  _tryDodgeIncoming(dt, projectiles, config) {
    this.dodgeTimer = Math.max(0, this.dodgeTimer - dt);
    if (!projectiles || this.dodgeTimer > 0 || (config.ai.dodgeStrength || 0) <= 0.5) return;

    const list = projectiles.projectiles;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.owner !== 'player') continue;
      this._dodgeVec.subVectors(this.position, p.pos);
      const dSq = this._dodgeVec.lengthSq();
      if (dSq > 30 * 30 || dSq < 2) continue;

      const d = Math.sqrt(dSq);
      const towardMe = this._dodgeVec.dot(p.dir) / d;
      if (towardMe < 0.88) continue; // bullet not heading at this bot

      this.dodgeTimer = 0.9 + Math.random() * 0.7;
      if (Math.random() > (config.ai.dodgeChance ?? 0.55)) return;

      // Sideways juke perpendicular to bullet direction
      this._strafeVec.crossVectors(p.dir, this._worldUp);
      if (this._strafeVec.lengthSq() < 0.05) this._strafeVec.set(1, 0, 0);
      else this._strafeVec.normalize();
      this.velocity.addScaledVector(this._strafeVec, this.strafeDir * config.ai.dodgeStrength);
      this.velocity.y += (Math.random() - 0.35) * config.ai.dodgeStrength * 0.45;
      this.strafeDir = -this.strafeDir;
      return;
    }
  }

  _updateCombat(dt, player, colliders, projectiles, config, combatCallbacks = null) {
    if (!player.alive) return;

    const dist = this.distToPlayer;

    // --- Close-range bot melee sword slash ---
    this.meleeTimer = Math.max(0, this.meleeTimer - dt);
    if (dist <= config.ai.meleeRange && this.meleeTimer <= 0) {
      this.meleeTimer = config.ai.meleeCooldown * (0.85 + Math.random() * 0.3);
      this.fireTimer = Math.max(this.fireTimer, 0.45);
      this.swordSwingAge = 0;
      this.swordSwingDir = -this.swordSwingDir;

      this._shootDir.subVectors(player.position, this.position).normalize();
      this.swordPivot.position.copy(this.position);
      this._aimPos.copy(this.position).add(this._shootDir);
      this.swordPivot.lookAt(this._aimPos);
      this.swordPivot.rotateZ(this.swordSwingDir > 0 ? 0.35 : -0.35);
      this.swordPivot.visible = true;

      let died = false;
      if (player.isRemote) {
        if (combatCallbacks?.onBotMeleeRemote) {
          combatCallbacks.onBotMeleeRemote(player, config.ai.meleeDamage, this._shootDir, config.ai.meleeKnockback, this.index);
        }
      } else {
        died = player.takeDamage(config.ai.meleeDamage, this._shootDir, config.ai.meleeKnockback);
      }
      projectiles.spawnImpactParticles(
        player.position,
        this._shootDir,
        this.palette.primary,
        died ? 18 : 9,
        died ? 1.2 : 0.9
      );
      projectiles.spawnShockRing(
        player.position,
        this._shootDir.clone().negate(),
        this.palette.primary,
        died ? 4.2 : 2.1,
        died ? 0.32 : 0.2
      );
      if (!player.isRemote && combatCallbacks?.onBotMelee) combatCallbacks.onBotMelee(dist, died, this.index, this.position, this._shootDir);
      return;
    }

    // --- Ranged shooting with smart velocity lead ---
    this.fireTimer -= dt;
    if (this.fireTimer > 0) return;

    if (dist > config.ai.shootRange || dist < 4) return;
    if (!this.hasLOS) return;

    const speed = Math.max(20, config.ai.projectileSpeed);
    const tFlight = Math.min(1.4, dist / speed);
    const lead = config.ai.aimLead ?? 0.78;
    // Slight iterative refinement for accurate intercept on fast-swinging players!
    this._aimPos.copy(player.position).addScaledVector(player.velocity, tFlight * lead);
    const refinedDist = this.position.distanceTo(this._aimPos);
    const refinedT = Math.min(1.4, refinedDist / speed);
    this._aimPos.copy(player.position).addScaledVector(player.velocity, refinedT * lead);

    this._shootDir.subVectors(this._aimPos, this.position).normalize();

    const spreadRad = (config.ai.spreadDeg * Math.PI) / 180;
    this._shootDir.x += (Math.random() - 0.5) * 2 * spreadRad;
    this._shootDir.y += (Math.random() - 0.5) * 2 * spreadRad;
    this._shootDir.z += (Math.random() - 0.5) * 2 * spreadRad;
    this._shootDir.normalize();

    const origin = this.position.clone().addScaledVector(this._shootDir, this.radius + 0.45);
    projectiles.fire({
      origin,
      direction: this._shootDir,
      speed: config.ai.projectileSpeed,
      damage: config.ai.damage,
      knockback: config.ai.knockback,
      colorHex: this.palette.primary,
      owner: this.index,
    });

    if (combatCallbacks?.onBotShoot) combatCallbacks.onBotShoot(dist, this.index, origin, this._shootDir, config.ai.projectileSpeed, this.palette.primary, config.ai.damage, config.ai.knockback);

    // Slight natural variance in cadence
    this.fireTimer = config.ai.fireCooldown * (0.8 + Math.random() * 0.4);
  }

  _handleNormalBehavior(dt, closestDist, splineLength, isClosed, sampler, colliders, config) {
    if (this.grappleGun.isGrappling()) {
      this.swingTimer += dt;

      const grapplePos = this.grappleGun.getGrapplePoint();
      this._toPlayer.subVectors(this.position, grapplePos);

      const timeLimitReached = this.swingTimer >= config.physics.maxSwingDuration;
      const swingPassedGrapple =
        this.swingTimer >= config.physics.minSwingDuration &&
        this._toPlayer.dot(this._tangent) > config.physics.releaseOffset;

      if (timeLimitReached || swingPassedGrapple) {
        this.grappleGun.stopGrapple();
      }
      return;
    }

    let targetDist = closestDist + config.query.lookAheadDistance;
    if (isClosed) {
      targetDist = ((targetDist % splineLength) + splineLength) % splineLength;
    } else {
      targetDist = Math.max(0, Math.min(splineLength, targetDist));
    }

    const tLookahead = targetDist / splineLength;
    this._queryAlongNormalPlane(tLookahead, sampler, colliders, config, false);
  }

  _handleEndBehavior(sampler, colliders, config) {
    if (this.grappleGun.isGrappling()) {
      this.isHoldingEnd = true;
      return;
    }
    this._queryAlongNormalPlane(1.0, sampler, colliders, config, true);
  }

  _queryAlongNormalPlane(tLookahead, sampler, colliders, config, holdEndOnHit) {
    sampler.curve.getPointAt(tLookahead, this._targetWorldPos);
    sampler.curve.getTangentAt(tLookahead, this._tangent).normalize();

    // Project normal plane at lookahead point
    const dotUp = this._worldUp.dot(this._tangent);
    this._proj.copy(this._tangent).multiplyScalar(dotUp);
    this._planeUp.subVectors(this._worldUp, this._proj);
    if (this._planeUp.lengthSq() < 1e-5) {
      this._planeUp.set(0, 1, 0);
    } else {
      this._planeUp.normalize();
    }
    this._planeSide.crossVectors(this._tangent, this._planeUp).normalize();

    this.debugLookaheadPoint.copy(this._targetWorldPos);
    this.debugTangent.copy(this._tangent);
    this.debugPlaneUp.copy(this._planeUp);
    this.debugPlaneSide.copy(this._planeSide);

    const sideMultiplier = this.swingingRight ? 1 : -1;
    const heightDivisions = Math.max(1, Math.round(config.query.heightDivisions));
    const minH = config.query.minQueryHeight;
    const maxH = config.query.maxQueryHeight;
    const heightStep = heightDivisions > 1 ? (maxH - minH) / (heightDivisions - 1) : 0;
    const depth = config.query.distanceDepth;
    const radius = config.query.queryRadius;

    this.grapplingQuery.beginSweep();

    for (let i = 0; i < heightDivisions; i++) {
      const currentHeight = minH + i * heightStep;
      this._startPt.copy(this._targetWorldPos).addScaledVector(this._planeUp, currentHeight);
      this._endPt.copy(this._startPt).addScaledVector(this._planeSide, sideMultiplier * depth);

      this.debugDesiredPoint.copy(this._startPt);

      if (
        this.grapplingQuery.queryGrapplePoint(
          this._startPt,
          this._endPt,
          radius,
          colliders,
          this._hitPt,
          this._hitNrm
        )
      ) {
        if (!holdEndOnHit) {
          this.swingingRight = !this.swingingRight;
        } else {
          this.isHoldingEnd = true;
        }
        this.swingTimer = 0;
        this.grappleGun.startGrapple(this.position, this._hitPt, this._hitNrm, config.physics);
        return;
      }
    }
  }

  /**
   * Fixed-timestep physics update (mirrors GrapplerAI.FixedUpdate + PhysX SpringJoint).
   */
  stepPhysics(dt, sharedSampler, navGraph, colliders, player, config) {
    if (!this.alive) return;

    const isChase = config.sim.mode === 'chase';
    const activeSampler = isChase && this.personalSampler ? this.personalSampler : sharedSampler;

    // 1. Gravity
    this.velocity.y -= config.physics.gravity * dt;

    // 2. Forward push force along spline tangent when NOT grappling
    if (!this.grappleGun.isGrappling() && !this.isHoldingEnd && activeSampler && activeSampler.length > 0.1) {
      getNearestSplineSample(activeSampler, this.position, this._closestPt, this._tangent);
      this.velocity.addScaledVector(this._tangent, config.physics.forwardPushForce * dt);
    }

    // Bots move ONLY via gravity + forward spline push + real SpringJoint grappling physics!
    // Vertical height changes happen naturally because currentHeight moves the path spline
    // up/down along the building walls, so the bot's SphereCast grapples higher/lower!

    // 3. SpringJoint force when grappling
    if (this.grappleGun.isGrappling()) {
      this.grappleGun.computeSpringForce(this.position, this.velocity, config.physics, this._springForce);
      const maxAccel = 450;
      if (this._springForce.lengthSq() > maxAccel * maxAccel) {
        this._springForce.setLength(maxAccel);
      }
      this.velocity.addScaledVector(this._springForce, dt);
    }

    // 4. Linear damping
    const dampFactor = Math.max(0, 1 - config.physics.linearDamping * dt);
    this.velocity.multiplyScalar(dampFactor);

    // Gentle speed cap
    const maxSpeed = 48;
    const spdSq = this.velocity.lengthSq();
    if (spdSq > maxSpeed * maxSpeed) {
      this.velocity.multiplyScalar(maxSpeed / Math.sqrt(spdSq));
    }

    // 5. Integrate position
    this.position.addScaledVector(this.velocity, dt);

    // 6. Ground safety floor bounce
    if (this.position.y < this.radius + 0.05) {
      this.position.y = this.radius + 0.05;
      if (this.velocity.y < 0) this.velocity.y *= -0.4;
    }

    // 7. Sphere vs AABB building collisions
    if (config.physics.enableCollision) {
      this._resolveBuildingCollisions(colliders);
    }

    // 8. Corner-stall recovery
    if (spdSq < 9 && !this.isHoldingEnd) {
      this._stallTimer += dt;
      if (this._stallTimer > 1.2) {
        this.grappleGun.stopGrapple();
        if (activeSampler && activeSampler.length > 0.1) {
          getNearestSplineSample(activeSampler, this.position, this._closestPt, this._tangent);
          this.position.copy(this._closestPt);
          this.position.y = Math.max(this.radius + 4, this.position.y + 2);
          this.velocity.copy(this._tangent).multiplyScalar(15);
        }
        this._stallTimer = 0;
      }
    } else {
      this._stallTimer = Math.max(0, this._stallTimer - dt * 2);
    }

    // 9. Out-of-bounds respawn safety
    if (this.position.lengthSq() > 420 * 420 || this.position.y > 220) {
      const avoidObj = Array.isArray(player) ? player[0] : player;
      if (isChase && avoidObj && navGraph) {
        this.spawnForChase(navGraph, avoidObj.position, config);
      } else if (sharedSampler) {
        this.spawnOnSpline(sharedSampler, this.index / Math.max(1, config.sim.botCount), config.ai.maxHp);
      }
    }
  }

  _resolveBuildingCollisions(colliders) {
    const r = this.radius;
    const p = this.position;
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      const cx = Math.max(b.min.x, Math.min(p.x, b.max.x));
      const cy = Math.max(b.min.y, Math.min(p.y, b.max.y));
      const cz = Math.max(b.min.z, Math.min(p.z, b.max.z));

      const dx = p.x - cx;
      const dy = p.y - cy;
      const dz = p.z - cz;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < r * r) {
        if (distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;
          const nz = dz / dist;
          const pen = r - dist;
          p.x += nx * pen;
          p.y += ny * pen;
          p.z += nz * pen;

          const vn = this.velocity.x * nx + this.velocity.y * ny + this.velocity.z * nz;
          if (vn < 0) {
            const restitution = 0.45;
            this.velocity.x -= (1 + restitution) * vn * nx;
            this.velocity.y -= (1 + restitution) * vn * ny;
            this.velocity.z -= (1 + restitution) * vn * nz;
          }
        } else {
          const toMinX = Math.abs(p.x - b.min.x);
          const toMaxX = Math.abs(b.max.x - p.x);
          const toMaxY = Math.abs(b.max.y - p.y);
          const toMinZ = Math.abs(p.z - b.min.z);
          const toMaxZ = Math.abs(b.max.z - p.z);
          const minFace = Math.min(toMinX, toMaxX, toMaxY, toMinZ, toMaxZ);
          if (minFace === toMaxY) p.y = b.max.y + r;
          else if (minFace === toMinX) p.x = b.min.x - r;
          else if (minFace === toMaxX) p.x = b.max.x + r;
          else if (minFace === toMinZ) p.z = b.min.z - r;
          else p.z = b.max.z + r;
        }
      }
    }
  }

  savePrevState() {
    this.prevPosition.copy(this.position);
  }

  updateVisuals(dt, ropeConfig, alpha = 1) {
    if (!this.alive) {
      this.ropeVisual.update(dt, ropeConfig);
      return;
    }
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      this.material.emissive.setHex(0xffffff);
      this.material.emissiveIntensity = 0.65 * Math.max(0, this.hitFlashTimer / 0.1);
    } else {
      this.material.emissiveIntensity = 0;
    }
    // Exponentially decay reconciliation offset so network corrections are imperceptibly smooth
    if (this.visualOffset.lengthSq() > 1e-6) {
      this.visualOffset.multiplyScalar(Math.exp(-15 * dt));
    } else {
      this.visualOffset.set(0, 0, 0);
    }
    this.renderPosition.lerpVectors(this.prevPosition, this.position, alpha).add(this.visualOffset);
    this.root.position.copy(this.renderPosition);
    // Subtle rolling rotation so the minimalist ceramic seams shine during swings
    this.ballMesh.rotation.x -= (this.velocity.z * dt) / this.radius * 0.35;
    this.ballMesh.rotation.z += (this.velocity.x * dt) / this.radius * 0.35;
    this.ropeVisual.update(dt, ropeConfig);

    // Animate bot melee slash arc
    if (this.swordSwingAge >= 0) {
      const dur = 0.22;
      this.swordSwingAge += dt;
      const t = this.swordSwingAge / dur;
      if (t >= 1) {
        this.swordSwingAge = -1;
        this.swordPivot.visible = false;
      } else {
        this.swordPivot.position.copy(this.renderPosition);
        this.swordBlade.rotation.y = (t - 0.5) * 2.4 * this.swordSwingDir;
        this.swordArc.scale.setScalar(0.75 + t * 0.55);
        this.swordArc.material.opacity = (1 - t) * 0.72;
        this.swordBlade.material.opacity = 1 - t;
      }
    }
  }

  dispose() {
    this.ropeVisual.dispose();
    this.scene.remove(this.swordPivot);
    this.scene.remove(this.root);
    this.material.dispose();
  }
}
