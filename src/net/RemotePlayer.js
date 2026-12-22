import * as THREE from 'three';
import { GrappleGunAI } from '../grappling/GrappleGunAI.js';
import { GrapplingRopeAI } from '../grappling/GrapplingRopeAI.js';
import { createBallTexture } from '../city/textures.js';

export const REMOTE_PALETTE = [
  { name: 'Cyan', primary: 0x06b6d4, accent: '#67e8f9', rope: 0x67e8f9 },
  { name: 'Emerald', primary: 0x10b981, accent: '#6ee7b7', rope: 0x6ee7b7 },
  { name: 'Magenta', primary: 0xd946ef, accent: '#f0abfc', rope: 0xf0abfc },
  { name: 'Gold', primary: 0xeab308, accent: '#fde047', rope: 0xfde047 },
  { name: 'Indigo', primary: 0x6366f1, accent: '#a5b4fc', rope: 0xa5b4fc },
  { name: 'Rose', primary: 0xf43f5e, accent: '#fda4af', rope: 0xfda4af },
  { name: 'Lime', primary: 0x84cc16, accent: '#bef264', rope: 0xbef264 },
  { name: 'Orange', primary: 0xf97316, accent: '#fdba74', rope: 0xfdba74 },
];

/**
 * Visual & interpolated representation of a remote human player in multiplayer.
 * Reuses GrappleGunAI + GrapplingRopeAI for live wavy grappling ropes.
 */
export class RemotePlayer {
  constructor(scene, id, name = 'PLAYER', colorIndex = 0) {
    this.scene = scene;
    this.id = id;
    this.isRemote = true;
    this.name = String(name || 'PLAYER').trim().toUpperCase().slice(0, 12) || 'PLAYER';
    this.colorIndex = colorIndex % REMOTE_PALETTE.length;
    this.palette = REMOTE_PALETTE[this.colorIndex];
    this.radius = 0.72;

    this.position = new THREE.Vector3(0, 16, 0);
    this.targetPosition = new THREE.Vector3(0, 16, 0);
    this.velocity = new THREE.Vector3();
    this.targetVelocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.hp = 100;
    this.maxHp = 100;
    this.alive = true;
    this.kills = 0;
    this.deaths = 0;
    this.weapon = 'rail';
    this.lastPoseAt = performance.now();
    this.hitFlashTimer = 0;
    this.hasReceivedPose = false;
    this.lastSeq = -1;
    this.visualOffset = new THREE.Vector3();
    this.predictedHitUntil = 0;
    this._springForce = new THREE.Vector3();

    this.swordSwingAge = -1;
    this.swordSwingDir = 1;

    // Clearcoat ceramic ball matching local player size & sheen
    this._tex = createBallTexture(this.palette.primary, this.palette.accent, true);
    this.material = new THREE.MeshPhysicalMaterial({
      map: this._tex.map,
      roughnessMap: this._tex.roughnessMap,
      roughness: 0.36,
      metalness: 0.22,
      clearcoat: 0.8,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.4,
      emissive: 0x000000,
      emissiveIntensity: 0,
    });

    this.root = new THREE.Group();
    this.ballMesh = new THREE.Mesh(new THREE.SphereGeometry(this.radius, 28, 20), this.material);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    this.root.add(this.ballMesh);

    this.gunTip = new THREE.Object3D();
    this.root.add(this.gunTip);

    // Floating callsign + HP bar sprite
    this._tagCanvas = document.createElement('canvas');
    this._tagCanvas.width = 256;
    this._tagCanvas.height = 72;
    this._tagCtx = this._tagCanvas.getContext('2d');
    this._tagTex = new THREE.CanvasTexture(this._tagCanvas);
    this._tagTex.minFilter = THREE.LinearFilter;
    this._tagSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this._tagTex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
    );
    this._tagSprite.position.set(0, this.radius + 1.05, 0);
    this._tagSprite.scale.set(3.8, 1.07, 1);
    this._tagSprite.renderOrder = 10;
    this.root.add(this._tagSprite);
    this._redrawTag(true);

    this.scene.add(this.root);

    // 3D sword slash rig
    this.swordPivot = new THREE.Group();
    this.swordPivot.visible = false;
    const bladeGeo = new THREE.BoxGeometry(0.11, 0.045, 4.6);
    bladeGeo.translate(0, 0, 2.7);
    this.swordBlade = new THREE.Mesh(
      bladeGeo,
      new THREE.MeshBasicMaterial({ color: this.palette.rope, transparent: true, opacity: 0.95 })
    );
    const arcGeo = new THREE.RingGeometry(1.6, 4.9, 22, 1, -Math.PI * 0.42, Math.PI * 0.84);
    arcGeo.rotateX(-Math.PI / 2);
    arcGeo.rotateY(-Math.PI / 2);
    this.swordArc = new THREE.Mesh(
      arcGeo,
      new THREE.MeshBasicMaterial({
        color: this.palette.rope,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      })
    );
    this.swordPivot.add(this.swordBlade, this.swordArc);
    this.scene.add(this.swordPivot);

    // Grapple rope visual
    this.grappleGun = new GrappleGunAI(this.gunTip);
    this.ropeVisual = new GrapplingRopeAI(this.scene, this.grappleGun, this.palette.rope);

    this._lastTagHp = -1;
    this._lastTagName = '';
    this._tmpTarget = new THREE.Vector3();
    this._tmpNormal = new THREE.Vector3(0, 1, 0);
    this._tmpDummyCfg = { maxDistanceRatio: 0.68, minDistanceRatio: 0.12 };
  }

  setName(name) {
    const clean = String(name || 'PLAYER').trim().toUpperCase().slice(0, 12) || 'PLAYER';
    if (clean !== this.name) {
      this.name = clean;
      this._redrawTag(true);
    }
  }

  _redrawTag(force = false) {
    const roundedHp = Math.ceil(Math.max(0, this.hp));
    if (!force && roundedHp === this._lastTagHp && this.name === this._lastTagName) return;
    this._lastTagHp = roundedHp;
    this._lastTagName = this.name;

    const ctx = this._tagCtx;
    const w = this._tagCanvas.width;
    const h = this._tagCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Dark translucent pill
    ctx.fillStyle = 'rgba(10, 15, 24, 0.72)';
    const pillW = Math.min(w - 16, Math.max(108, this.name.length * 18 + 38));
    const pillX = (w - pillW) / 2;
    ctx.beginPath();
    ctx.roundRect(pillX, 8, pillW, 44, 10);
    ctx.fill();

    // Accent top stripe
    ctx.fillStyle = this.palette.accent;
    ctx.fillRect(pillX + 10, 8, pillW - 20, 3);

    // Name text
    ctx.font = '600 22px Barlow, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(this.name, w / 2, 29);

    // Tiny HP bar
    const barW = pillW - 24;
    const barX = (w - barW) / 2;
    const pct = Math.max(0, Math.min(1, this.hp / Math.max(1, this.maxHp)));
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.fillRect(barX, 43, barW, 4);
    ctx.fillStyle = pct <= 0.25 ? '#ef4444' : pct <= 0.55 ? '#f59e0b' : this.palette.accent;
    ctx.fillRect(barX, 43, barW * pct, 4);

    this._tagTex.needsUpdate = true;
  }

  applyPose(pkt, maxHp = 100, halfRttSec = 0, playerPhysicsCfg = null) {
    if (!pkt) return;
    if (pkt.seq !== undefined) {
      if (pkt.seq <= this.lastSeq && this.lastSeq - pkt.seq < 1000) return;
      this.lastSeq = pkt.seq;
    }
    this.maxHp = maxHp;

    const now = performance.now();
    const ext = Math.max(0, Math.min(0.12, halfRttSec));
    const vx = pkt.vx ?? this.targetVelocity.x;
    const vy = pkt.vy ?? this.targetVelocity.y;
    const vz = pkt.vz ?? this.targetVelocity.z;
    this.targetVelocity.set(vx, vy, vz);

    if (pkt.px !== undefined) {
      const tx = pkt.px + vx * ext;
      const ty = pkt.py + vy * ext;
      const tz = pkt.pz + vz * ext;
      this.targetPosition.set(tx, ty, tz);

      if (!this.hasReceivedPose || this.position.distanceToSquared(this.targetPosition) > 36 * 36) {
        this.position.copy(this.targetPosition);
        this.velocity.copy(this.targetVelocity);
        this.visualOffset.set(0, 0, 0);
        this.root.position.copy(this.position);
      } else {
        // Save visual world position so reconciliation NEVER visibly ticks!
        const oldX = this.position.x + this.visualOffset.x;
        const oldY = this.position.y + this.visualOffset.y;
        const oldZ = this.position.z + this.visualOffset.z;

        const err = this.position.distanceTo(this.targetPosition);
        const posBlend = err > 8 ? 0.5 : err > 2 ? 0.3 : 0.18;
        this.position.lerp(this.targetPosition, posBlend);
        this.velocity.lerp(this.targetVelocity, 0.45);

        this.visualOffset.set(
          oldX - this.position.x,
          oldY - this.position.y,
          oldZ - this.position.z
        );
        if (this.visualOffset.lengthSq() > 14 * 14) {
          this.visualOffset.setLength(14);
        }
      }
      this.hasReceivedPose = true;
    }

    if (pkt.y !== undefined) this.yaw = pkt.y;
    if (pkt.p !== undefined) this.pitch = pkt.p;
    if (pkt.hp !== undefined && now >= this.predictedHitUntil) {
      this.hp = pkt.hp;
    }
    if (pkt.a !== undefined) {
      const nextAlive = Boolean(pkt.a);
      if (now >= this.predictedHitUntil || !nextAlive) {
        this.alive = nextAlive;
      }
    }
    if (pkt.k !== undefined) this.kills = pkt.k;
    if (pkt.d !== undefined) this.deaths = pkt.d;
    if (pkt.w) this.weapon = pkt.w;
    if (pkt.n) this.setName(pkt.n);

    if (pkt.g && pkt.gx !== undefined) {
      this._tmpTarget.set(pkt.gx, pkt.gy, pkt.gz);
      const cfg = playerPhysicsCfg || this._tmpDummyCfg;
      if (!this.grappleGun.isGrappling()) {
        this.grappleGun.startGrapple(this.position, this._tmpTarget, this._tmpNormal, cfg);
      } else {
        this.grappleGun.grapplePoint.copy(this._tmpTarget);
      }
      if (pkt.gi > 0) this.grappleGun.initialDistance = pkt.gi;
    } else if (this.grappleGun.isGrappling()) {
      this.grappleGun.stopGrapple();
    }

    this.lastPoseAt = now;
    this._redrawTag();
  }

  /**
   * Direct sync from Host's authoritative ServerPlayer simulation (zero lag on Host!).
   */
  applyFromServerPlayer(sp, maxHp = 100) {
    this.maxHp = maxHp;
    this.position.copy(sp.position);
    this.velocity.copy(sp.velocity);
    this.yaw = sp.yaw;
    this.pitch = sp.pitch;
    this.hp = sp.hp;
    this.alive = sp.alive && sp.inArena;
    this.kills = sp.kills;
    this.deaths = sp.deaths;
    this.weapon = sp.weapon;
    this.setName(sp.name);
    this.hasReceivedPose = true;
    this.lastPoseAt = performance.now();
    this.visualOffset.set(0, 0, 0);

    if (sp.grappleActive) {
      if (!this.grappleGun.isGrappling()) {
        this.grappleGun.startGrapple(this.position, sp.grapplePoint, this._tmpNormal, this._tmpDummyCfg);
      } else {
        this.grappleGun.grapplePoint.copy(sp.grapplePoint);
      }
      if (sp.grappleInitDist > 0) this.grappleGun.initialDistance = sp.grappleInitDist;
    } else if (this.grappleGun.isGrappling()) {
      this.grappleGun.stopGrapple();
    }
    this._redrawTag();
  }

  predictDamage(dmg, holdMs = 340) {
    this.hitFlashTimer = 0.14;
    this.hp = Math.max(0, this.hp - dmg);
    this.predictedHitUntil = performance.now() + holdMs;
    this._redrawTag();
    return this.hp <= 0;
  }

  triggerHitFlash() {
    this.hitFlashTimer = 0.12;
  }

  triggerSwordSlash(pos, dir) {
    this.swordSwingAge = 0;
    this.swordSwingDir = -this.swordSwingDir;
    this.swordPivot.position.set(pos.x, pos.y, pos.z);
    this._tmpTarget.set(pos.x + dir.x, pos.y + dir.y, pos.z + dir.z);
    this.swordPivot.lookAt(this._tmpTarget);
    this.swordPivot.rotateZ(this.swordSwingDir > 0 ? 0.38 : -0.38);
    this.swordPivot.visible = true;
  }

  update(dt, ropeConfig, colliders = null, playerCfg = null, physicsCfg = null) {
    this.root.visible = this.alive && this.hasReceivedPose;
    if (!this.alive || !this.hasReceivedPose) {
      this.grappleGun.stopGrapple();
      this.ropeVisual.update(dt, ropeConfig);
      this.swordPivot.visible = false;
      this.visualOffset.set(0, 0, 0);
      return;
    }

    // Continuous smooth physics prediction every render frame (zero sawtooth ticking!)
    const staleness = (performance.now() - this.lastPoseAt) / 1000;
    if (staleness < 0.25) {
      if (physicsCfg) {
        this.velocity.y -= physicsCfg.gravity * dt;
      }
      if (this.grappleGun.isGrappling() && playerCfg) {
        this.grappleGun.computeSpringForce(this.position, this.velocity, playerCfg, this._springForce);
        const maxAccel = 480;
        if (this._springForce.lengthSq() > maxAccel * maxAccel) {
          this._springForce.setLength(maxAccel);
        }
        this.velocity.addScaledVector(this._springForce, dt);
      }
      const maxSpd = 56;
      if (this.velocity.lengthSq() > maxSpd * maxSpd) {
        this.velocity.setLength(maxSpd);
      }
      this.position.addScaledVector(this.velocity, dt);
    }

    if (this.position.y < this.radius) {
      this.position.y = this.radius;
      if (this.velocity.y < 0) this.velocity.y = 0;
    }

    // Lightweight building collision clamp during extrapolation
    if (colliders) {
      const r = this.radius;
      const p = this.position;
      for (let i = 0; i < colliders.length; i++) {
        const b = colliders[i];
        if (p.x + r < b.min.x || p.x - r > b.max.x || p.y + r < b.min.y || p.y - r > b.max.y || p.z + r < b.min.z || p.z - r > b.max.z) continue;
        const cx = Math.max(b.min.x, Math.min(p.x, b.max.x));
        const cy = Math.max(b.min.y, Math.min(p.y, b.max.y));
        const cz = Math.max(b.min.z, Math.min(p.z, b.max.z));
        const dx = p.x - cx;
        const dy = p.y - cy;
        const dz = p.z - cz;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < r * r && distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          const pen = r - dist;
          p.x += (dx / dist) * pen;
          p.y += (dy / dist) * pen;
          p.z += (dz / dist) * pen;
        }
      }
    }

    // Smoothly decay visual reconciliation offset
    if (this.visualOffset.lengthSq() > 1e-6) {
      this.visualOffset.multiplyScalar(Math.exp(-16 * dt));
    } else {
      this.visualOffset.set(0, 0, 0);
    }

    this.root.position.set(
      this.position.x + this.visualOffset.x,
      this.position.y + this.visualOffset.y,
      this.position.z + this.visualOffset.z
    );

    const spd = this.velocity.length();
    if (spd > 0.3) {
      this.ballMesh.rotation.x -= ((this.velocity.z * dt) / this.radius) * 0.45;
      this.ballMesh.rotation.z += ((this.velocity.x * dt) / this.radius) * 0.45;
    }

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      this.material.emissive.setHex(0xffffff);
      this.material.emissiveIntensity = 0.7 * Math.max(0, this.hitFlashTimer / 0.12);
    } else {
      this.material.emissiveIntensity = 0;
    }

    this.ropeVisual.update(dt, ropeConfig);

    if (this.swordSwingAge >= 0) {
      const dur = 0.22;
      this.swordSwingAge += dt;
      const t = this.swordSwingAge / dur;
      if (t >= 1) {
        this.swordSwingAge = -1;
        this.swordPivot.visible = false;
      } else {
        this.swordPivot.position.copy(this.position);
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
    this._tagTex.dispose();
    this._tagSprite.material.dispose();
  }
}
