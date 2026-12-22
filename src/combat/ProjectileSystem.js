import * as THREE from 'three';
import { raycastWorld } from '../nav/GridNavGraph.js';

/**
 * Upgraded projectile & ballistic VFX system:
 * - Sleek rifle & enemy bullets with bright cores + real multi-point fading trails
 * - Volumetric 3D Sniper / Rail beam (bright white inner core + outer glow cylinder + shock rings)
 * - Crisp muzzle flashes on fire
 * - Directional spark particles on wall & ball hits
 */
export class ProjectileSystem {
  constructor(scene) {
    this.scene = scene;
    this.projectiles = [];
    this.pops = [];
    this.beams = [];
    this.particles = [];
    this.flashes = [];

    this.bulletHeadGeo = new THREE.CylinderGeometry(0.065, 0.095, 1.15, 7);
    this.bulletHeadGeo.rotateX(Math.PI / 2);
    this.enemyBulletGeo = new THREE.CapsuleGeometry(0.18, 0.45, 4, 8);
    this.enemyBulletGeo.rotateX(Math.PI / 2);
    this.popGeo = new THREE.RingGeometry(0.32, 0.56, 20);
    this.flashGeo = new THREE.SphereGeometry(0.55, 8, 6);
    this.sparkGeo = new THREE.BoxGeometry(0.14, 0.14, 0.48);
    this.beamCylGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    this.beamCylGeo.rotateX(Math.PI / 2);
    this.beamRingGeo = new THREE.TorusGeometry(0.7, 0.07, 6, 20);

    this._nextPos = new THREE.Vector3();
    this._hitPt = new THREE.Vector3();
    this._hitNrm = new THREE.Vector3();
    this._segDir = new THREE.Vector3();
    this._toCenter = new THREE.Vector3();
    this._lookTarget = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  /**
   * Brief crisp muzzle flash sphere right at gun/ball launch point.
   */
  spawnMuzzleFlash(origin, colorHex = 0xfff7ed, scale = 1.0) {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.flashGeo, mat);
    mesh.position.copy(origin);
    mesh.scale.setScalar(scale * 0.9);
    this.scene.add(mesh);
    this.flashes.push({ mesh, age: 0, life: 0.085, startScale: scale });
  }

  /**
   * Directional spark / impact particles flying off walls or balls.
   */
  spawnImpactParticles(position, normal, colorHex = 0xfef3c7, count = 8, speedScale = 1.0) {
    const baseN = normal && normal.lengthSq() > 0.1 ? normal : this._up;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xffffff : colorHex,
        transparent: true,
        opacity: 1,
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.copy(position).addScaledVector(baseN, 0.15);

      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.25) * 18,
        (Math.random() - 0.5) * 18
      )
        .addScaledVector(baseN, 8 + Math.random() * 10)
        .multiplyScalar(speedScale);

      this._lookTarget.copy(mesh.position).add(vel);
      mesh.lookAt(this._lookTarget);
      this.scene.add(mesh);

      this.particles.push({
        mesh,
        vel,
        age: 0,
        life: 0.2 + Math.random() * 0.22,
      });
    }
  }

  /**
   * Crisp expanding shock ring aligned to surface normal (or camera/direction).
   */
  spawnShockRing(position, normal, colorHex = 0x38bdf8, maxScale = 2.6, life = 0.26) {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.popGeo, mat);
    mesh.position.copy(position).addScaledVector(normal || this._up, 0.14);
    this._lookTarget.copy(mesh.position).add(normal || this._up);
    mesh.lookAt(this._lookTarget);
    this.scene.add(mesh);
    this.pops.push({ mesh, age: 0, life, maxScale });
  }

  /**
   * Fires a sleek bullet (fast player Rifle bolt OR bright enemy pulse) with real fading trail!
   */
  fire({ origin, direction, speed, damage, knockback, colorHex, owner, life = 3.2, isBolt = false, isRemoteVisual = false }) {
    const dir = direction.clone().normalize();

    // Bright core bullet head
    const headMat = new THREE.MeshBasicMaterial({
      color: isBolt ? 0xfffbeb : 0xffffff,
    });
    const mesh = new THREE.Mesh(isBolt ? this.bulletHeadGeo : this.enemyBulletGeo, headMat);
    mesh.position.copy(origin);
    this._lookTarget.copy(origin).add(dir);
    mesh.lookAt(this._lookTarget);
    this.scene.add(mesh);

    // Sleek glowing outer jacket for enemy bullets so they pop clearly to dodge
    let glowMesh = null;
    if (!isBolt) {
      glowMesh = new THREE.Mesh(
        this.enemyBulletGeo,
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.52,
          depthWrite: false,
        })
      );
      glowMesh.scale.setScalar(1.48);
      mesh.add(glowMesh);
    }

    // Real multi-point tapering bullet tracer trail!
    const trailLen = isBolt ? 7 : 10;
    const trailPositions = new Float32Array(trailLen * 3);
    for (let i = 0; i < trailLen; i++) {
      trailPositions[i * 3] = origin.x;
      trailPositions[i * 3 + 1] = origin.y;
      trailPositions[i * 3 + 2] = origin.z;
    }
    const trailGeo = new THREE.BufferGeometry();
    const trailAttr = new THREE.BufferAttribute(trailPositions, 3);
    trailGeo.setAttribute('position', trailAttr);
    const trailMat = new THREE.LineBasicMaterial({
      color: isBolt ? 0xfbbf24 : colorHex,
      transparent: true,
      opacity: isBolt ? 0.85 : 0.72,
    });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    trailLine.frustumCulled = false;
    this.scene.add(trailLine);

    // Muzzle flash right at launch point
    this.spawnMuzzleFlash(origin, isBolt ? 0xfef08a : colorHex, isBolt ? 0.95 : 0.8);

    this.projectiles.push({
      mesh,
      trailLine,
      trailAttr,
      trailPositions,
      trailLen,
      colorHex,
      pos: origin.clone(),
      vel: dir.multiplyScalar(speed),
      dir,
      damage,
      knockback,
      owner,
      age: 0,
      life,
      radius: isBolt ? 0.36 : 0.44,
      isBolt,
      isRemoteVisual,
    });
  }

  /**
   * Volumetric 3D Sniper / Railgun beam: bright white inner core + thick translucent outer halo + muzzle flash + rings!
   */
  spawnTracer(start, end, colorHex = 0x38bdf8, life = 0.36) {
    const delta = new THREE.Vector3().subVectors(end, start);
    const len = delta.length();
    if (len < 0.2) return;

    const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
    const dir = delta.clone().divideScalar(len);

    // Inner razor-white hot core cylinder
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    const coreMesh = new THREE.Mesh(this.beamCylGeo, coreMat);
    coreMesh.position.copy(mid);
    coreMesh.lookAt(end);
    coreMesh.scale.set(0.11, 0.11, len);
    this.scene.add(coreMesh);

    // Outer volumetric glowing sheath cylinder
    const outerMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const outerMesh = new THREE.Mesh(this.beamCylGeo, outerMat);
    outerMesh.position.copy(mid);
    outerMesh.lookAt(end);
    outerMesh.scale.set(0.32, 0.32, len);
    this.scene.add(outerMesh);

    // 2 crisp subtle muzzle/mid railgun shock rings perpendicular to beam
    const rings = [];
    const ringFracs = [0.06, 0.28];
    for (const frac of ringFracs) {
      if (len * frac < 2) continue;
      const rMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(this.beamRingGeo, rMat);
      ring.position.lerpVectors(start, end, frac);
      ring.lookAt(end);
      ring.scale.setScalar(0.55);
      this.scene.add(ring);
      rings.push(ring);
    }

    // Muzzle flash burst
    this.spawnMuzzleFlash(start, 0xe0f2fe, 1.45);

    this.beams.push({
      coreMesh,
      outerMesh,
      rings,
      dir,
      age: 0,
      life,
    });
  }

  /**
   * Minimalist Kinetic Sniper trail: crisp warm-ivory needle line + faint vapor ring.
   * Deliberately understated compared to Rail's glowing cyan laser beam.
   */
  spawnKineticTracer(start, end, life = 0.44) {
    const delta = new THREE.Vector3().subVectors(end, start);
    const len = delta.length();
    if (len < 0.2) return;

    const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);

    // Ultra-thin razor ivory core (no thick glowing outer sheath)
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfef3c7,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const coreMesh = new THREE.Mesh(this.beamCylGeo, coreMat);
    coreMesh.position.copy(mid);
    coreMesh.lookAt(end);
    coreMesh.scale.set(0.055, 0.055, len);
    this.scene.add(coreMesh);

    // Subtle matte charcoal/gold smoke wisp sheath (very delicate)
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xd97706,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const outerMesh = new THREE.Mesh(this.beamCylGeo, outerMat);
    outerMesh.position.copy(mid);
    outerMesh.lookAt(end);
    outerMesh.scale.set(0.16, 0.16, len);
    this.scene.add(outerMesh);

    // Single subtle vapor ring near muzzle
    const rings = [];
    if (len > 4) {
      const rMat = new THREE.MeshBasicMaterial({
        color: 0xf8fafc,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(this.beamRingGeo, rMat);
      ring.position.lerpVectors(start, end, Math.min(0.08, 3.2 / len));
      ring.lookAt(end);
      ring.scale.setScalar(0.35);
      this.scene.add(ring);
      rings.push(ring);
    }

    // Tight crisp warm muzzle pop
    this.spawnMuzzleFlash(start, 0xfef3c7, 1.05);

    this.beams.push({
      coreMesh,
      outerMesh,
      rings,
      age: 0,
      life,
      isKinetic: true,
    });
  }

  _segmentHitsSphere(a, b, center, r) {
    this._segDir.subVectors(b, a);
    const lenSq = this._segDir.lengthSq();
    if (lenSq < 1e-6) return a.distanceToSquared(center) <= r * r;
    this._toCenter.subVectors(center, a);
    const t = Math.max(0, Math.min(1, this._toCenter.dot(this._segDir) / lenSq));
    const cx = a.x + this._segDir.x * t - center.x;
    const cy = a.y + this._segDir.y * t - center.y;
    const cz = a.z + this._segDir.z * t - center.z;
    return cx * cx + cy * cy + cz * cz <= r * r;
  }

  update(dt, colliders, player, bots, callbacks, remotePlayers = null) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this._removeProjectile(i);
        continue;
      }

      this._nextPos.copy(p.pos).addScaledVector(p.vel, dt);

      // 1. Check wall hit
      const wallHit = raycastWorld(p.pos, this._nextPos, colliders, this._hitPt, this._hitNrm);
      if (wallHit) {
        this.spawnImpactParticles(this._hitPt, this._hitNrm, p.isBolt ? 0xfde68a : p.colorHex, 6, 0.75);
        this.spawnShockRing(this._hitPt, this._hitNrm, p.isBolt ? 0xfbbf24 : p.colorHex, 1.25, 0.18);
        this._removeProjectile(i);
        continue;
      }

      // 2. Check ground hit
      if (this._nextPos.y <= 0.18) {
        const gPt = new THREE.Vector3(this._nextPos.x, 0.18, this._nextPos.z);
        this.spawnImpactParticles(gPt, this._up, p.isBolt ? 0xfde68a : p.colorHex, 5, 0.7);
        this._removeProjectile(i);
        continue;
      }

      let hitEntity = false;

      // 3. Player projectile hits bots or remote players
      if (p.owner === 'player') {
        if (!p.isRemoteVisual) {
          for (let b = 0; b < bots.length; b++) {
            const bot = bots[b];
            if (!bot.alive) continue;
            if (this._segmentHitsSphere(p.pos, this._nextPos, bot.position, bot.radius + p.radius + 0.35)) {
              const killed = callbacks?.onPlayerHitBot
                ? callbacks.onPlayerHitBot(bot, p.damage, p.dir, p.knockback)
                : bot.takeDamage(p.damage, p.dir, p.knockback);
              this.spawnImpactParticles(
                bot.position,
                p.dir.clone().negate(),
                bot.palette.primary,
                killed ? 18 : 8,
                killed ? 1.3 : 0.9
              );
              this.spawnShockRing(bot.position, p.dir.clone().negate(), bot.palette.primary, killed ? 4.4 : 1.9, killed ? 0.34 : 0.18);
              hitEntity = true;
              break;
            }
          }
          if (!hitEntity && remotePlayers && remotePlayers.length > 0) {
            for (let r = 0; r < remotePlayers.length; r++) {
              const rp = remotePlayers[r];
              if (!rp.alive || !rp.hasReceivedPose) continue;
              if (this._segmentHitsSphere(p.pos, this._nextPos, rp.position, rp.radius + p.radius + 0.35)) {
                rp.triggerHitFlash();
                this.spawnImpactParticles(rp.position, p.dir.clone().negate(), rp.palette.primary, 10, 1.0);
                this.spawnShockRing(rp.position, p.dir.clone().negate(), rp.palette.primary, 2.2, 0.2);
                if (callbacks?.onPlayerHitRemote) {
                  callbacks.onPlayerHitRemote(rp, p.damage, p.dir, p.knockback);
                }
                hitEntity = true;
                break;
              }
            }
          }
        }
      } else if (!p.isRemoteVisual) {
        // 4. Bot projectile hits local player (and on Host, also checks remote guests!)
        if (player && player.alive && this._segmentHitsSphere(p.pos, this._nextPos, player.position, player.radius + p.radius + 0.18)) {
          const died = player.takeDamage(p.damage, p.dir, p.knockback);
          this.spawnImpactParticles(player.position, p.dir.clone().negate(), 0xef4444, died ? 16 : 7, 1.0);
          if (callbacks?.onBotHitPlayer) callbacks.onBotHitPlayer(died);
          hitEntity = true;
        } else if (remotePlayers && remotePlayers.length > 0 && callbacks?.onBotHitRemote) {
          for (let r = 0; r < remotePlayers.length; r++) {
            const rp = remotePlayers[r];
            if (!rp.alive || !rp.hasReceivedPose) continue;
            if (this._segmentHitsSphere(p.pos, this._nextPos, rp.position, rp.radius + p.radius + 0.2)) {
              this.spawnImpactParticles(rp.position, p.dir.clone().negate(), rp.palette.primary, 8, 0.9);
              callbacks.onBotHitRemote(rp, p.damage, p.dir, p.knockback);
              hitEntity = true;
              break;
            }
          }
        }
      }

      if (hitEntity) {
        this._removeProjectile(i);
        continue;
      }

      // Shift trail positions & advance head
      const arr = p.trailPositions;
      for (let k = p.trailLen - 1; k > 0; k--) {
        arr[k * 3] = arr[(k - 1) * 3];
        arr[k * 3 + 1] = arr[(k - 1) * 3 + 1];
        arr[k * 3 + 2] = arr[(k - 1) * 3 + 2];
      }
      p.pos.copy(this._nextPos);
      arr[0] = p.pos.x;
      arr[1] = p.pos.y;
      arr[2] = p.pos.z;
      p.trailAttr.needsUpdate = true;
      p.mesh.position.copy(p.pos);
    }

    // Update shock rings
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const pop = this.pops[i];
      pop.age += dt;
      if (pop.age >= pop.life) {
        this.scene.remove(pop.mesh);
        pop.mesh.material.dispose();
        this.pops.splice(i, 1);
        continue;
      }
      const t = pop.age / pop.life;
      pop.mesh.scale.setScalar(0.5 + t * pop.maxScale);
      pop.mesh.material.opacity = (1 - t) * 0.85;
    }

    // Update volumetric Rail/Sniper beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      b.age += dt;
      if (b.age >= b.life) {
        this.scene.remove(b.coreMesh);
        this.scene.remove(b.outerMesh);
        b.coreMesh.material.dispose();
        b.outerMesh.material.dispose();
        for (const r of b.rings) {
          this.scene.remove(r);
          r.material.dispose();
        }
        this.beams.splice(i, 1);
        continue;
      }
      const t = b.age / b.life;
      const ease = 1 - t * t;
      if (b.isKinetic) {
        b.coreMesh.material.opacity = ease;
        b.coreMesh.scale.x = 0.055 * (1 - t * 0.85);
        b.coreMesh.scale.y = 0.055 * (1 - t * 0.85);
        b.outerMesh.material.opacity = (1 - t) * 0.22;
        b.outerMesh.scale.x = 0.16 * (1 + t * 2.1);
        b.outerMesh.scale.y = 0.16 * (1 + t * 2.1);
        for (const r of b.rings) {
          r.scale.setScalar(0.35 + t * 1.45);
          r.material.opacity = (1 - t) * 0.45;
        }
      } else {
        b.coreMesh.material.opacity = ease;
        b.coreMesh.scale.x = 0.11 * ease;
        b.coreMesh.scale.y = 0.11 * ease;
        b.outerMesh.material.opacity = ease * 0.56;
        b.outerMesh.scale.x = 0.32 * (1 + t * 0.75);
        b.outerMesh.scale.y = 0.32 * (1 + t * 0.75);
        for (const r of b.rings) {
          r.scale.setScalar(0.55 + t * 2.1);
          r.material.opacity = (1 - t) * 0.65;
        }
      }
    }

    // Update muzzle flashes
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.age += dt;
      if (f.age >= f.life) {
        this.scene.remove(f.mesh);
        f.mesh.material.dispose();
        this.flashes.splice(i, 1);
        continue;
      }
      const t = f.age / f.life;
      f.mesh.scale.setScalar(f.startScale * (0.9 + t * 0.9));
      f.mesh.material.opacity = 1 - t;
    }

    // Update impact spark particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.age += dt;
      if (pt.age >= pt.life) {
        this.scene.remove(pt.mesh);
        pt.mesh.material.dispose();
        this.particles.splice(i, 1);
        continue;
      }
      pt.vel.y -= 26 * dt;
      pt.mesh.position.addScaledVector(pt.vel, dt);
      const t = pt.age / pt.life;
      pt.mesh.scale.setScalar(1 - t * 0.85);
      pt.mesh.material.opacity = 1 - t;
    }
  }

  _removeProjectile(index) {
    const p = this.projectiles[index];
    this.scene.remove(p.mesh);
    this.scene.remove(p.trailLine);
    p.mesh.material.dispose();
    p.trailLine.geometry.dispose();
    p.trailLine.material.dispose();
    this.projectiles.splice(index, 1);
  }

  /**
   * Destroys incoming enemy projectiles inside the player's melee sword arc!
   */
  sliceProjectilesInCone(origin, forwardDir, range) {
    let sliced = 0;
    const toProj = new THREE.Vector3();
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (p.owner === 'player') continue;
      toProj.subVectors(p.pos, origin);
      const dist = toProj.length();
      if (dist > range + 1.2) continue;
      if (dist > 0.1) {
        toProj.multiplyScalar(1 / dist);
        if (toProj.dot(forwardDir) < 0.2) continue;
      }
      this.spawnImpactParticles(p.pos, forwardDir, 0xf8fafc, 6, 0.8);
      this._removeProjectile(i);
      sliced++;
    }
    return sliced;
  }

  clear() {
    while (this.projectiles.length > 0) {
      this._removeProjectile(this.projectiles.length - 1);
    }
    for (const pop of this.pops) {
      this.scene.remove(pop.mesh);
      pop.mesh.material.dispose();
    }
    this.pops = [];
    for (const b of this.beams) {
      this.scene.remove(b.coreMesh);
      this.scene.remove(b.outerMesh);
      b.coreMesh.material.dispose();
      b.outerMesh.material.dispose();
      for (const r of b.rings) {
        this.scene.remove(r);
        r.material.dispose();
      }
    }
    this.beams = [];
    for (const f of this.flashes) {
      this.scene.remove(f.mesh);
      f.mesh.material.dispose();
    }
    this.flashes = [];
    for (const pt of this.particles) {
      this.scene.remove(pt.mesh);
      pt.mesh.material.dispose();
    }
    this.particles = [];
  }
}
