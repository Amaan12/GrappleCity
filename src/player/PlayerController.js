import * as THREE from 'three';
import { GrappleGunAI } from '../grappling/GrappleGunAI.js';
import { GrapplingRopeAI } from '../grappling/GrapplingRopeAI.js';
import { raycastWorld } from '../nav/GridNavGraph.js';
import { PLAYER_PALETTE } from '../config.js';
import { createBallTexture } from '../city/textures.js';
import { stepPlayerPhysics, pickPlayerSpawn } from '../physics/playerPhysics.js';

/**
 * Playable third-person grappling ball shooter.
 * - Minimalist smooth sphere matching the bots
 * - Pointer-lock mouse look with wall-safe third-person camera
 * - WASD move/air-steer, Space jump, Right-Click/E grapple, Left-Click shoot
 * - Uses the exact same GrappleGunAI SpringJoint + GrapplingRopeAI wavy rope!
 */
export class PlayerController {
  constructor(scene, camera, canvas, config) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;
    this.config = config;

    this.radius = 0.72;
    this.position = new THREE.Vector3(0, 14, 0);
    this.prevPosition = new THREE.Vector3(0, 14, 0);
    this.renderPosition = new THREE.Vector3(0, 14, 0);
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0.08;
    this.camDistCurrent = config.player.camDistance;
    this.grounded = false;
    this.coyoteTimer = 0;
    this.airJumpsLeft = 1;
    this.visualOffset = new THREE.Vector3();
    this._jumpQueued = false;
    this._lastJumpFired = false;
    this.grappleActive = false;
    this.grapplePoint = new THREE.Vector3();
    this.grappleInitDist = 0;

    this.hp = config.player.maxHp;
    this.alive = true;
    this.respawnTimer = 0;
    this.timeSinceDamage = 99;
    this.regenTickTimer = 0;
    this.regenFlashTimer = 0;
    this.fireTimer = 0;
    this.swordTimer = 0;
    this.swordSwingAge = -1;
    this.swordSwingDir = 1;
    this._requestSword = false;
    this.kills = 0;
    this.deaths = 0;

    this.active = true;
    this.pointerLocked = false;
    this.keys = new Set();
    this.fireHeld = false;
    this.grappleHeld = false;
    this.lookBehind = false;

    // Game-feel camera shake & dynamic FOV
    this.shakeTrauma = 0;
    this.baseFov = 62;
    camera.fov = this.baseFov;
    camera.updateProjectionMatrix();
    this.fovKick = 0;

    // Minimalist photoreal clearcoat ceramic sphere player mesh
    this._texLight = createBallTexture(PLAYER_PALETTE.primary, '#38bdf8', true);
    this._texDark = createBallTexture(PLAYER_PALETTE.primaryDarkTheme, '#0ea5e9', true);
    this.material = new THREE.MeshPhysicalMaterial({
      map: this._texLight.map,
      roughnessMap: this._texLight.roughnessMap,
      roughness: 0.42,
      metalness: 0.18,
      clearcoat: 0.72,
      clearcoatRoughness: 0.14,
      envMapIntensity: 1.35,
    });
    this.root = new THREE.Group();
    this.ballMesh = new THREE.Mesh(new THREE.SphereGeometry(this.radius, 28, 20), this.material);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    this.root.add(this.ballMesh);

    this.gunTip = new THREE.Object3D();
    this.root.add(this.gunTip);
    this.scene.add(this.root);

    // Minimalist 3D sword slash rig (aligned along +Z so lookAt(aimTarget) sweeps straight ahead!)
    this.swordPivot = new THREE.Group();
    this.swordPivot.visible = false;
    const bladeGeo = new THREE.BoxGeometry(0.11, 0.045, 4.6);
    bladeGeo.translate(0, 0, 2.7);
    this.swordBlade = new THREE.Mesh(
      bladeGeo,
      new THREE.MeshBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.95 })
    );
    const arcGeo = new THREE.RingGeometry(1.6, 4.9, 22, 1, -Math.PI * 0.42, Math.PI * 0.84);
    arcGeo.rotateX(-Math.PI / 2);
    arcGeo.rotateY(-Math.PI / 2);
    this.swordArc = new THREE.Mesh(
      arcGeo,
      new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      })
    );
    this.swordPivot.add(this.swordBlade, this.swordArc);
    this.scene.add(this.swordPivot);

    // Reuse exact same SpringJoint & wavy rope as bots!
    this.grappleGun = new GrappleGunAI(this.gunTip);
    this.ropeVisual = new GrapplingRopeAI(this.scene, this.grappleGun, PLAYER_PALETTE.rope);

    // Scratch vectors
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this._springForce = new THREE.Vector3();
    this._camDir = new THREE.Vector3();
    this._camIdeal = new THREE.Vector3();
    this._camTarget = new THREE.Vector3();
    this._camLookAt = new THREE.Vector3();
    this._rayStart = new THREE.Vector3();
    this._rayEnd = new THREE.Vector3();
    this._hitPt = new THREE.Vector3();
    this._hitNrm = new THREE.Vector3();

    this._bindEvents();
  }

  _bindEvents() {
    this._onKeyDown = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      this.keys.add(e.code);
      if (this.active && e.code === 'Space' && !this.config.sim.paused) {
        e.preventDefault();
        this._jumpQueued = true;
      }
      if (this.active && e.code === 'KeyE') {
        this.grappleHeld = true;
        this._requestGrapple = true;
      }
      if (this.active && e.code === 'KeyF' && !this.config.sim.paused) {
        this._requestSword = true;
      }
      if (this.active && e.code === 'KeyV') {
        this.lookBehind = true;
      }
      if (this.active && e.code === 'Digit1') {
        if (this.config.player.enableRifle) {
          this.setWeapon('rifle');
        } else {
          this.setWeapon(this.config.player.selectedSniper || 'rail');
        }
      } else if (this.active && e.code === 'Digit2') {
        this.setWeapon(this.config.player.selectedSniper || 'rail');
      }
    };

    this._onWheel = () => {
      if (!this.active || !this.pointerLocked) return;
      if (!this.config.player.enableRifle) return; // only 1 sniper active unless deprecated Rifle is toggled on
      const sniper = this.config.player.selectedSniper || 'rail';
      this.setWeapon(this.config.player.weapon === 'rifle' ? sniper : 'rifle');
    };

    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyE') {
        this.grappleHeld = false;
        this.grappleGun.stopGrapple();
      }
      if (e.code === 'KeyV') {
        this.lookBehind = false;
      }
    };

    this._onMouseMove = (e) => {
      if (!this.active || !this.pointerLocked) return;
      // Guard against Chrome's occasional huge bogus movement spikes under pointer lock
      const mx = Math.max(-120, Math.min(120, e.movementX));
      const my = Math.max(-120, Math.min(120, e.movementY));
      const sens = this.config.player.mouseSensitivity;
      const ySign = this.config.player.invertY ? -1 : 1;
      // Standard non-inverted mouse: move UP (my < 0) => look UP (pitch decreases, lookAt rises)
      this.yaw -= mx * sens;
      this.pitch += my * sens * ySign;
      this.pitch = Math.max(-1.18, Math.min(1.18, this.pitch));
    };

    this._onMouseDown = (e) => {
      if (!this.active || !this.pointerLocked) return;
      if (e.button === 0) {
        this.fireHeld = true;
      } else if (e.button === 2) {
        this.grappleHeld = true;
        this._requestGrapple = true;
      }
    };

    this._onMouseUp = (e) => {
      if (e.button === 0) {
        this.fireHeld = false;
      } else if (e.button === 2) {
        this.grappleHeld = false;
        this.grappleGun.stopGrapple();
      }
    };

    this._onContextMenu = (e) => {
      if (this.active) e.preventDefault();
    };

    this._onPointerLockChange = () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      if (!this.pointerLocked) {
        this.fireHeld = false;
        this.grappleHeld = false;
        this.grappleGun.stopGrapple();
      }
      if (this.onLockChange) this.onLockChange(this.pointerLocked);
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('wheel', this._onWheel, { passive: true });
    this.canvas.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
    document.addEventListener('pointerlockchange', this._onPointerLockChange);
  }

  setSelectedSniper(sniperId) {
    const next = sniperId === 'kinetic' ? 'kinetic' : 'rail';
    this.config.player.selectedSniper = next;
    this.setWeapon(next);
  }

  setWeapon(weapon) {
    let next = weapon;
    if (next === 'rifle' && !this.config.player.enableRifle) {
      next = this.config.player.selectedSniper || 'rail';
    }
    if (next !== 'rifle' && next !== 'rail' && next !== 'kinetic') {
      next = this.config.player.selectedSniper || 'rail';
    }
    if (this.config.player.weapon !== next && this.onWeaponSwitchSound) {
      this.onWeaponSwitchSound();
    }
    this.config.player.weapon = next;
    // Shift player ball's sleek minimalist accent finish subtly per weapon skin!
    if (this._texLight && this._texDark) {
      const tint = next === 'kinetic' ? 0xfffbeb : next === 'rail' ? 0xf0f9ff : 0xffffff;
      this.material.color.setHex(tint);
    }
    if (this.onWeaponChange) this.onWeaponChange(this.config.player.weapon);
  }

  addShake(amount) {
    this.shakeTrauma = Math.min(1.0, this.shakeTrauma + amount);
  }

  addFovKick(amount) {
    this.fovKick = Math.min(10, this.fovKick + amount);
  }

  requestPointerLock() {
    if (!this.active || !this.canvas.requestPointerLock) return;
    try {
      const result = this.canvas.requestPointerLock();
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Embedded webviews may disallow pointer lock; mouse-drag fallback still works
    }
  }

  setAtmosphere(mode) {
    const tex = mode === 'dark' ? this._texDark : this._texLight;
    this.material.map = tex.map;
    this.material.roughnessMap = tex.roughnessMap;
    this.material.needsUpdate = true;
  }

  setActive(active) {
    this.active = active;
    this.root.visible = active;
    if (!active) {
      this.grappleGun.stopGrapple();
      this.ropeVisual.update(0.016, this.config.rope);
      this.fireHeld = false;
      this.grappleHeld = false;
      if (document.pointerLockElement === this.canvas) {
        document.exitPointerLock();
      }
    }
  }

  spawn(navGraph, spawnIdx = 0) {
    const sp = pickPlayerSpawn(navGraph, spawnIdx);
    const sx = sp.x;
    const sz = sp.z;
    this.position.set(sx, sp.y, sz);
    this.prevPosition.copy(this.position);
    this.renderPosition.copy(this.position);
    this.visualOffset.set(0, 0, 0);
    this.velocity.set(0, 0, 0);
    this.grounded = false;
    this.coyoteTimer = 0;
    this.airJumpsLeft = 1;
    this._jumpQueued = false;
    this.grappleActive = false;
    this.grappleInitDist = 0;
    // Face directly down the open street corridor (along -Z)
    this.yaw = 0;
    this.pitch = 0.08;
    this.camDistCurrent = this.config.player.camDistance;
    this.hp = this.config.player.maxHp;
    this.alive = true;
    this.respawnTimer = 0;
    this.timeSinceDamage = 99;
    this.regenTickTimer = 0;
    this.root.visible = this.active;
    this.grappleGun.stopGrapple();
    this.root.position.copy(this.position);

    // Snap camera immediately behind player so frame 1 is framed crisply
    if (this.active) {
      const dist = this.config.player.camDistance;
      const h = this.config.player.camHeight;
      this.camera.position.set(sx, 14 + h * 0.45 + 1.6, sz + dist);
      this.camera.lookAt(sx, 14 + h * 0.45, sz - 24);
    }
  }

  _tryJump() {
    if (!this.alive) return;
    if (this.grounded || this.coyoteTimer > 0) {
      this.velocity.y = Math.max(this.velocity.y, this.config.player.jumpSpeed);
      this.grounded = false;
      this.coyoteTimer = 0;
    } else if (this.airJumpsLeft > 0) {
      this.velocity.y = Math.max(this.velocity.y, this.config.player.jumpSpeed * 0.92);
      this.airJumpsLeft--;
    }
  }

  takeDamage(amount, hitDir, knockback) {
    if (!this.alive) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.timeSinceDamage = 0;
    this.regenTickTimer = 0;
    this.velocity.addScaledVector(hitDir, knockback);
    this.velocity.y += knockback * 0.28;
    // Strong crisp camera shake when getting shot!
    this.addShake(Math.min(0.9, 0.45 + amount * 0.02));
    this.addFovKick(3.2);

    if (this.hp <= 0) {
      this.alive = false;
      this.deaths++;
      this.respawnTimer = this.config.player.respawnDelay;
      this.grappleGun.stopGrapple();
      this.root.visible = false;
      return true;
    }
    return false;
  }

  _computeAimPoint(colliders, bots, maxDist = 220, remotePlayers = null) {
    this._rayStart.copy(this.camera.position);
    this.camera.getWorldDirection(this._camDir);
    this._rayEnd.copy(this._rayStart).addScaledVector(this._camDir, maxDist);

    let bestDist = maxDist;
    const bestPoint = this._rayEnd.clone();

    // Check buildings
    const wallHit = raycastWorld(this._rayStart, this._rayEnd, colliders, this._hitPt, this._hitNrm);
    let hitNormal = new THREE.Vector3(0, 1, 0);
    let hitBuilding = false;
    if (wallHit) {
      bestDist = this._rayStart.distanceTo(wallHit.point);
      bestPoint.copy(wallHit.point);
      hitNormal.copy(wallHit.normal);
      hitBuilding = true;
    }

    // Check live bots (for accurate crosshair aiming in third person)
    let hitBot = null;
    let hitRemote = null;
    if (bots) {
      const seg = this._camDir;
      for (let i = 0; i < bots.length; i++) {
        const bot = bots[i];
        if (!bot.alive) continue;
        const ox = bot.position.x - this._rayStart.x;
        const oy = bot.position.y - this._rayStart.y;
        const oz = bot.position.z - this._rayStart.z;
        const proj = ox * seg.x + oy * seg.y + oz * seg.z;
        if (proj < 0 || proj > bestDist) continue;
        const dSq = ox * ox + oy * oy + oz * oz - proj * proj;
        const hitR = bot.radius + 0.52;
        if (dSq <= hitR * hitR) {
          bestDist = proj;
          bestPoint.copy(bot.position);
          hitBuilding = false;
          hitBot = bot;
          hitRemote = null;
        }
      }
    }

    // Check remote human players
    if (remotePlayers && remotePlayers.length > 0) {
      const seg = this._camDir;
      for (let i = 0; i < remotePlayers.length; i++) {
        const rp = remotePlayers[i];
        if (!rp.alive || !rp.hasReceivedPose) continue;
        const ox = rp.position.x - this._rayStart.x;
        const oy = rp.position.y - this._rayStart.y;
        const oz = rp.position.z - this._rayStart.z;
        const proj = ox * seg.x + oy * seg.y + oz * seg.z;
        if (proj < 0 || proj > bestDist) continue;
        const dSq = ox * ox + oy * oy + oz * oz - proj * proj;
        const hitR = rp.radius + 0.55;
        if (dSq <= hitR * hitR) {
          bestDist = proj;
          bestPoint.copy(rp.position);
          hitBuilding = false;
          hitBot = null;
          hitRemote = rp;
        }
      }
    }

    return { point: bestPoint, normal: hitNormal, hitBuilding, hitBot, hitRemote, distance: bestDist };
  }

  updateActions(dt, colliders, bots, projectiles, navGraph, callbacks = null, remotePlayers = null) {
    if (!this.active) return;

    if (!this.alive) {
      this.respawnTimer = Math.max(0, this.respawnTimer - dt);
      if (this.respawnTimer <= 0 && !this.serverControlled) {
        this.spawn(navGraph, Math.floor(Math.random() * 6));
      }
      return;
    }

    // Tick-based HP regeneration after no-damage delay
    this.timeSinceDamage += dt;
    this.regenFlashTimer = Math.max(0, this.regenFlashTimer - dt);
    if (
      this.config.player.regenEnabled &&
      this.hp < this.config.player.maxHp &&
      this.timeSinceDamage >= this.config.player.regenDelay
    ) {
      this.regenTickTimer += dt;
      const interval = Math.max(0.1, this.config.player.regenInterval);
      if (this.regenTickTimer >= interval) {
        this.regenTickTimer -= interval;
        this.hp = Math.min(this.config.player.maxHp, this.hp + this.config.player.regenAmount);
        this.regenFlashTimer = 0.16;
      }
    } else {
      this.regenTickTimer = 0;
    }

    // --- Melee Sword Slash (F key) — sweeps everything in front of player! ---
    this.swordTimer = Math.max(0, this.swordTimer - dt);
    if (this._requestSword) {
      this._requestSword = false;
      if (this.swordTimer <= 0) {
        this.swordTimer = this.config.player.swordCooldown;
        this.swordSwingAge = 0;
        this.swordSwingDir = -this.swordSwingDir;

        this.camera.getWorldDirection(this._camDir).normalize();
        // Only apply lunge if user explicitly raises Sword Lunge slider (default 0 = no dash!)
        if (this.config.player.swordLunge > 0.01) {
          this.velocity.addScaledVector(this._camDir, this.config.player.swordLunge);
        }

        // Orient slash pivot in front of the player ball
        this.swordPivot.position.copy(this.position);
        this._rayEnd.copy(this.position).add(this._camDir);
        this.swordPivot.lookAt(this._rayEnd);
        this.swordPivot.rotateZ(this.swordSwingDir > 0 ? 0.38 : -0.38);
        this.swordPivot.visible = true;

        this.addShake(0.24);
        this.addFovKick(4.5);
        if (callbacks?.onSwordSlash) callbacks.onSwordSlash(this.position, this._camDir);

        const range = this.config.player.swordRange;
        const dmg = this.config.player.swordDamage;
        const kb = this.config.player.swordKnockback;

        // Slice incoming enemy bullets in the slash cone!
        projectiles.sliceProjectilesInCone(this.position, this._camDir, range);

        // Hit every live bot in the generous front arc (~150° cone)
        const toBot = new THREE.Vector3();
        for (let i = 0; i < bots.length; i++) {
          const bot = bots[i];
          if (!bot.alive) continue;
          toBot.subVectors(bot.position, this.position);
          const dist = toBot.length();
          if (dist > range + bot.radius) continue;
          if (dist > 0.1) {
            toBot.multiplyScalar(1 / dist);
            if (toBot.dot(this._camDir) < 0.22) continue;
          } else {
            toBot.copy(this._camDir);
          }

          if (callbacks?.onPlayerHitBot) {
            const killed = callbacks.onPlayerHitBot(bot, dmg, toBot, kb);
            if (killed !== undefined) {
              projectiles.spawnImpactParticles(
                bot.position,
                toBot,
                killed ? bot.palette.primary : 0xe0f2fe,
                killed ? 20 : 10,
                killed ? 1.35 : 0.95
              );
              projectiles.spawnShockRing(
                bot.position,
                toBot.clone().negate(),
                bot.palette.primary,
                killed ? 4.8 : 2.3,
                killed ? 0.34 : 0.22
              );
            }
          }
        }

        // Hit remote human players in multiplayer!
        if (remotePlayers && remotePlayers.length > 0) {
          for (let i = 0; i < remotePlayers.length; i++) {
            const rp = remotePlayers[i];
            if (!rp.alive || !rp.hasReceivedPose) continue;
            toBot.subVectors(rp.position, this.position);
            const dist = toBot.length();
            if (dist > range + rp.radius + 0.3) continue;
            if (dist > 0.1) {
              toBot.multiplyScalar(1 / dist);
              if (toBot.dot(this._camDir) < 0.22) continue;
            } else {
              toBot.copy(this._camDir);
            }
            rp.triggerHitFlash();
            projectiles.spawnImpactParticles(rp.position, toBot, rp.palette.primary, 12, 1.0);
            projectiles.spawnShockRing(rp.position, toBot.clone().negate(), rp.palette.primary, 2.8, 0.24);
            if (callbacks?.onPlayerHitRemote) {
              callbacks.onPlayerHitRemote(rp, dmg, toBot.clone(), kb);
            }
          }
        }
      }
    }

    // Process grapple fire request (Right-Click / E)
    if (this._requestGrapple) {
      this._requestGrapple = false;
      if (this.grappleHeld && !this.grappleGun.isGrappling()) {
        const aim = this._computeAimPoint(colliders, null, this.config.player.grappleRange);
        if (aim.hitBuilding) {
          this.grappleGun.startGrapple(this.position, aim.point, aim.normal, this.config.player);
          this.addShake(0.14);
          if (callbacks?.onGrapple) callbacks.onGrapple();
        }
      }
    }

    // Process primary shooting (Left-Click)
    this.fireTimer = Math.max(0, this.fireTimer - dt);
    if (this.fireHeld && this.fireTimer <= 0) {
      if (this.config.player.weapon === 'kinetic') {
        // --- Weapon 3: Minimalist Kinetic Bolt Sniper (ivory razor trail + dry deep punch) ---
        const aim = this._computeAimPoint(colliders, bots, this.config.player.kineticRange, remotePlayers);
        const origin = this.position.clone();
        const dir = aim.point.clone().sub(origin).normalize();
        const tracerStart = origin.clone().addScaledVector(dir, this.radius + 0.35);

        projectiles.spawnKineticTracer(tracerStart, aim.point, 0.44);
        this.addShake(0.36);
        this.addFovKick(5.0);
        this.pitch -= 0.022;
        if (callbacks?.onShootKinetic) callbacks.onShootKinetic(tracerStart, aim.point, dir);

        const dmg = this.config.player.railOneShot
          ? Math.max(this.config.player.kineticDamage, this.config.ai.maxHp)
          : this.config.player.kineticDamage;

        if (aim.hitRemote && aim.hitRemote.alive) {
          const rDmg = this.config.player.railOneShot
            ? Math.max(this.config.player.kineticDamage, this.config.player.maxHp)
            : this.config.player.kineticDamage;
          aim.hitRemote.triggerHitFlash();
          projectiles.spawnImpactParticles(aim.hitRemote.position, dir.clone().negate(), 0xfef3c7, 12, 1.0);
          projectiles.spawnShockRing(aim.hitRemote.position, dir.clone().negate(), 0xfef3c7, 2.6, 0.24);
          if (callbacks?.onPlayerHitRemote) {
            callbacks.onPlayerHitRemote(aim.hitRemote, rDmg, dir, this.config.player.kineticKnockback);
          }
        } else if (aim.hitBot && aim.hitBot.alive) {
          const killed = callbacks?.onPlayerHitBot
            ? callbacks.onPlayerHitBot(aim.hitBot, dmg, dir, this.config.player.kineticKnockback)
            : aim.hitBot.takeDamage(dmg, dir, this.config.player.kineticKnockback);
          projectiles.spawnImpactParticles(
            aim.hitBot.position,
            dir.clone().negate(),
            killed ? 0xfef3c7 : aim.hitBot.palette.primary,
            killed ? 16 : 8,
            killed ? 1.25 : 0.85
          );
          projectiles.spawnShockRing(
            aim.hitBot.position,
            dir.clone().negate(),
            0xfef3c7,
            killed ? 4.2 : 1.9,
            killed ? 0.32 : 0.2
          );
        } else if (aim.hitBuilding) {
          projectiles.spawnImpactParticles(aim.point, aim.normal, 0xfef3c7, 9, 0.85);
          projectiles.spawnShockRing(aim.point, aim.normal, 0xe2e8f0, 1.8, 0.22);
        }
        this.fireTimer = this.config.player.kineticCooldown;
      } else if (this.config.player.weapon === 'rail') {
        // --- Weapon 2: Hitscan Rail / Sniper with volumetric 3D beam ---
        const aim = this._computeAimPoint(colliders, bots, this.config.player.railRange, remotePlayers);
        const origin = this.position.clone();
        const dir = aim.point.clone().sub(origin).normalize();
        const tracerStart = origin.clone().addScaledVector(dir, this.radius + 0.35);

        projectiles.spawnTracer(tracerStart, aim.point, PLAYER_PALETTE.projectile, 0.36);
        this.addShake(0.32);
        this.addFovKick(4.2);
        this.pitch -= 0.018; // subtle tactile recoil climb!
        if (callbacks?.onShootRail) callbacks.onShootRail(tracerStart, aim.point, dir);

        const dmg = this.config.player.railOneShot
          ? Math.max(this.config.player.railDamage, this.config.ai.maxHp)
          : this.config.player.railDamage;

        if (aim.hitRemote && aim.hitRemote.alive) {
          const rDmg = this.config.player.railOneShot
            ? Math.max(this.config.player.railDamage, this.config.player.maxHp)
            : this.config.player.railDamage;
          aim.hitRemote.triggerHitFlash();
          projectiles.spawnImpactParticles(aim.hitRemote.position, dir.clone().negate(), aim.hitRemote.palette.primary, 14, 1.1);
          projectiles.spawnShockRing(aim.hitRemote.position, dir.clone().negate(), aim.hitRemote.palette.primary, 2.8, 0.25);
          if (callbacks?.onPlayerHitRemote) {
            callbacks.onPlayerHitRemote(aim.hitRemote, rDmg, dir, this.config.player.railKnockback);
          }
        } else if (aim.hitBot && aim.hitBot.alive) {
          const killed = callbacks?.onPlayerHitBot
            ? callbacks.onPlayerHitBot(aim.hitBot, dmg, dir, this.config.player.railKnockback)
            : aim.hitBot.takeDamage(dmg, dir, this.config.player.railKnockback);
          projectiles.spawnImpactParticles(
            aim.hitBot.position,
            dir.clone().negate(),
            aim.hitBot.palette.primary,
            killed ? 20 : 10,
            killed ? 1.35 : 0.95
          );
          projectiles.spawnShockRing(
            aim.hitBot.position,
            dir.clone().negate(),
            aim.hitBot.palette.primary,
            killed ? 4.8 : 2.2,
            killed ? 0.38 : 0.22
          );
        } else if (aim.hitBuilding) {
          projectiles.spawnImpactParticles(aim.point, aim.normal, 0x7dd3fc, 12, 1.0);
          projectiles.spawnShockRing(aim.point, aim.normal, PLAYER_PALETTE.projectile, 2.2, 0.24);
        }
        this.fireTimer = this.config.player.railCooldown;
      } else {
        // --- Weapon 1: Fast AK-47 style Projectile Rifle ---
        const aim = this._computeAimPoint(colliders, bots, 240, remotePlayers);
        const origin = this.position.clone();
        const dir = aim.point.clone().sub(origin).normalize();
        const spreadRad = ((this.config.player.rifleSpreadDeg || 0) * Math.PI) / 180;
        if (spreadRad > 0) {
          dir.x += (Math.random() - 0.5) * 2 * spreadRad;
          dir.y += (Math.random() - 0.5) * 2 * spreadRad;
          dir.z += (Math.random() - 0.5) * 2 * spreadRad;
          dir.normalize();
        }
        origin.addScaledVector(dir, this.radius + 0.5);
        projectiles.fire({
          origin,
          direction: dir,
          speed: this.config.player.projectileSpeed,
          damage: this.config.player.damage,
          knockback: this.config.player.knockback,
          colorHex: PLAYER_PALETTE.projectile,
          owner: 'player',
          isBolt: true,
        });
        this.addShake(0.09);
        this.pitch -= 0.005; // tiny AK climb kick
        if (callbacks?.onShootRifle) callbacks.onShootRifle(origin, dir);
        this.fireTimer = this.config.player.fireCooldown;
      }
    }
  }

  sampleMoveInput() {
    let fwd = 0;
    let right = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) fwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) fwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;
    return {
      fwd,
      right,
      yaw: this.yaw,
      pitch: this.pitch,
      jump: false,
    };
  }

  consumeQueuedJump() {
    const j = this._jumpQueued;
    this._jumpQueued = false;
    return j;
  }

  _syncGrappleFieldsFromGun() {
    const g = this.grappleGun.isGrappling();
    this.grappleActive = g;
    if (g) {
      this.grapplePoint.copy(this.grappleGun.getGrapplePoint());
      this.grappleInitDist = this.grappleGun.initialDistance;
    } else {
      this.grappleInitDist = 0;
    }
  }

  stepPhysics(dt, colliders, inputOverride = null) {
    if (!this.active || !this.alive) return;

    this._syncGrappleFieldsFromGun();
    const input = inputOverride || {
      ...this.sampleMoveInput(),
      jump: this.consumeQueuedJump(),
    };
    stepPlayerPhysics(this, input, dt, colliders, this.config.player, this.config.physics);
  }

  /**
   * Reconciles local predicted player state against Host's authoritative snapshot
   * and replays any unacked buffered inputs so there is zero drift AND zero snapping!
   */
  applyAuthoritativeState(tuple, pendingInputs, colliders, fixedDt, config) {
    // Tuple: [id, name, px, py, pz, vx, vy, vz, yaw, pitch, grounded, coyote, airJumps, hp, alive, kills, deaths, g, gx, gy, gz, gi, w, ackSeq]
    const serverAlive = Boolean(tuple[14]);
    const serverHp = tuple[13];
    const serverKills = tuple[15];
    const serverDeaths = tuple[16];
    const ackSeq = tuple[23] || 0;

    this.kills = serverKills;
    this.deaths = serverDeaths;
    this.hp = serverHp;

    const wasAlive = this.alive;
    this.alive = serverAlive;
    this.root.visible = this.active && this.alive;

    if (!serverAlive) {
      if (wasAlive) {
        this.respawnTimer = this.config.player.respawnDelay;
      }
      this.grappleGun.stopGrapple();
      this.grappleActive = false;
      this.grappleInitDist = 0;
      pendingInputs.length = 0;
      return;
    }

    // Drop acknowledged inputs
    while (pendingInputs.length > 0 && pendingInputs[0].seq <= ackSeq) {
      pendingInputs.shift();
    }

    const oldRenderX = this.renderPosition.x + this.visualOffset.x;
    const oldRenderY = this.renderPosition.y + this.visualOffset.y;
    const oldRenderZ = this.renderPosition.z + this.visualOffset.z;

    // Rewind to Host authoritative state
    const sx = tuple[2];
    const sy = tuple[3];
    const sz = tuple[4];
    const svx = tuple[5];
    const svy = tuple[6];
    const svz = tuple[7];

    const rewindState = {
      position: new THREE.Vector3(sx, sy, sz),
      velocity: new THREE.Vector3(svx, svy, svz),
      grounded: Boolean(tuple[10]),
      coyoteTimer: tuple[11],
      airJumpsLeft: tuple[12],
      radius: this.radius,
      grappleActive: Boolean(tuple[17]),
      grapplePoint: new THREE.Vector3(tuple[18], tuple[19], tuple[20]),
      grappleInitDist: tuple[21],
    };

    // Replay all unacked local input ticks on top of the authoritative state!
    for (let i = 0; i < pendingInputs.length; i++) {
      const entry = pendingInputs[i];
      rewindState.grappleActive = entry.grappleActive;
      if (entry.grappleActive) {
        rewindState.grapplePoint.copy(entry.grapplePoint);
        rewindState.grappleInitDist = entry.grappleInitDist;
      }
      stepPlayerPhysics(rewindState, entry.input, fixedDt, colliders, config.player, config.physics);
    }

    const dx = rewindState.position.x - this.position.x;
    const dy = rewindState.position.y - this.position.y;
    const dz = rewindState.position.z - this.position.z;
    const errSq = dx * dx + dy * dy + dz * dz;

    if (!wasAlive || errSq > 16 * 16) {
      // Respawn / hard warp -> snap cleanly
      this.position.copy(rewindState.position);
      this.prevPosition.copy(rewindState.position);
      this.renderPosition.copy(rewindState.position);
      this.velocity.copy(rewindState.velocity);
      this.grounded = rewindState.grounded;
      this.coyoteTimer = rewindState.coyoteTimer;
      this.airJumpsLeft = rewindState.airJumpsLeft;
      this.visualOffset.set(0, 0, 0);
    } else if (errSq > 0.06 * 0.06) {
      // Smoothly adopt reconciled physics state while keeping visual sphere rock-steady!
      this.position.copy(rewindState.position);
      this.prevPosition.copy(rewindState.position);
      this.velocity.copy(rewindState.velocity);
      this.grounded = rewindState.grounded;
      this.coyoteTimer = rewindState.coyoteTimer;
      this.airJumpsLeft = rewindState.airJumpsLeft;
      this.visualOffset.set(
        oldRenderX - this.position.x,
        oldRenderY - this.position.y,
        oldRenderZ - this.position.z
      );
      if (this.visualOffset.lengthSq() > 10 * 10) {
        this.visualOffset.setLength(10);
      }
    }
  }

  savePrevState() {
    this.prevPosition.copy(this.position);
  }

  updateVisuals(dt, colliders, alpha = 1) {
    if (!this.active) return;

    // Exponentially decay reconciliation offset so corrections are completely invisible
    if (this.visualOffset.lengthSq() > 1e-6) {
      this.visualOffset.multiplyScalar(Math.exp(-16 * dt));
    } else {
      this.visualOffset.set(0, 0, 0);
    }

    // Smooth fixed-timestep render interpolation eliminates physics-vs-frame stutter completely
    this.renderPosition.lerpVectors(this.prevPosition, this.position, alpha).add(this.visualOffset);
    this.root.position.copy(this.renderPosition);

    // Subtle rolling spin matching ball velocity so the minimalist ceramic texture shines!
    const spd = this.velocity.length();
    if (spd > 0.3) {
      this.ballMesh.rotation.x -= (this.velocity.z * dt) / this.radius * 0.45;
      this.ballMesh.rotation.z += (this.velocity.x * dt) / this.radius * 0.45;
    }

    this.ropeVisual.update(dt, this.config.rope);

    // Zero-jitter locked-orbit third-person camera computed from the exact same renderPosition
    const desiredDist = this.config.player.camDistance;
    const camH = this.config.player.camHeight;
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);

    this._camTarget.set(
      this.renderPosition.x,
      this.renderPosition.y + camH * 0.45,
      this.renderPosition.z
    );

    // Unit direction from pivot back toward camera.
    // Holding V flips ONLY the camera view 180° behind the player — WASD controls stay unchanged,
    // and grapple (E / Right-Click), shoot, and sword all still work seamlessly via camera aim!
    const viewYaw = this.lookBehind ? this.yaw + Math.PI : this.yaw;
    this._camDir.set(
      Math.sin(viewYaw) * cosP,
      sinP,
      Math.cos(viewYaw) * cosP
    );

    this._camIdeal.copy(this._camTarget).addScaledVector(this._camDir, desiredDist);
    this._camIdeal.y += 1.0;

    // Instant pull-in on wall contact, smooth ease-out when clearing a wall
    let targetDist = desiredDist;
    const camHit = raycastWorld(this._camTarget, this._camIdeal, colliders, this._hitPt, this._hitNrm);
    if (camHit) {
      targetDist = Math.max(2.0, this._camTarget.distanceTo(this._hitPt) - 0.85);
    }

    if (targetDist < this.camDistCurrent) {
      this.camDistCurrent = targetDist;
    } else {
      this.camDistCurrent = THREE.MathUtils.lerp(
        this.camDistCurrent,
        targetDist,
        Math.min(1, dt * 10)
      );
    }

    this.camera.position.copy(this._camTarget).addScaledVector(this._camDir, this.camDistCurrent);
    this.camera.position.y += 1.0;
    if (this.camera.position.y < 1.0) this.camera.position.y = 1.0;

    // Trauma-based camera shake (exponential decay)
    if (this.shakeTrauma > 0.001) {
      const shake = this.shakeTrauma * this.shakeTrauma;
      const sx = (Math.random() - 0.5) * 2 * shake * 0.72;
      const sy = (Math.random() - 0.5) * 2 * shake * 0.62;
      const sz = (Math.random() - 0.5) * 2 * shake * 0.45;
      this.camera.position.x += sx;
      this.camera.position.y += sy;
      this.camera.position.z += sz;
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.4);
    }

    // Animate 3D minimalist sword slash crescent
    if (this.swordSwingAge >= 0) {
      const slashDur = 0.2;
      this.swordSwingAge += dt;
      const t = this.swordSwingAge / slashDur;
      if (t >= 1) {
        this.swordSwingAge = -1;
        this.swordPivot.visible = false;
      } else {
        this.swordPivot.position.copy(this.renderPosition);
        const sweep = (t - 0.5) * 2.4 * this.swordSwingDir;
        this.swordBlade.rotation.y = sweep;
        const arcScale = 0.75 + t * 0.55;
        this.swordArc.scale.setScalar(arcScale);
        this.swordArc.material.opacity = (1 - t) * 0.72;
        this.swordBlade.material.opacity = 1 - t;
      }
    }

    // Subtle dynamic FOV boost when swinging vs. normal (gentle, never dizzying)
    this.fovKick = THREE.MathUtils.lerp(this.fovKick, 0, Math.min(1, dt * 8));
    const speedFov = this.grappleGun.isGrappling()
      ? Math.min(5.5, spd * 0.11)
      : Math.min(2.2, spd * 0.045);
    const targetFov = this.baseFov + speedFov + this.fovKick;
    if (Math.abs(this.camera.fov - targetFov) > 0.04) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, dt * 5.5));
      this.camera.updateProjectionMatrix();
    }

    // Look straight opposite _camDir through the pivot for crisp, rock-steady third-person aiming
    this._camLookAt.copy(this._camTarget).addScaledVector(this._camDir, -40);
    this.camera.lookAt(this._camLookAt);
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('wheel', this._onWheel);
    this.canvas.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    document.removeEventListener('pointerlockchange', this._onPointerLockChange);
    this.ropeVisual.dispose();
    this.scene.remove(this.swordPivot);
    this.scene.remove(this.root);
  }
}
