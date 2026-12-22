import * as THREE from 'three';

/**
 * Lightweight pooled spark bursts + anchor latch ring flares when hooks attach to walls.
 */
export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.sparks = [];
    this.rings = [];

    this.sparkGeo = new THREE.OctahedronGeometry(0.22, 0);
    this.ringGeo = new THREE.RingGeometry(0.35, 0.72, 16);
  }

  spawnLatch() {
    // Clean minimalist grapple attachment — no flashy ring/indicator
  }

  update(dt) {
    // Update sparks
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.scene.remove(s.mesh);
        s.mesh.material.dispose();
        this.sparks.splice(i, 1);
        continue;
      }
      s.vel.y -= 18 * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      const t = s.age / s.life;
      const scale = 1 - t * 0.85;
      s.mesh.scale.setScalar(scale);
      s.mesh.material.opacity = 1 - t;
    }

    // Update impact rings
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      if (r.age >= r.life) {
        this.scene.remove(r.mesh);
        r.mesh.material.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const t = r.age / r.life;
      r.mesh.scale.setScalar(0.6 + t * 2.8);
      r.mesh.material.opacity = (1 - t) * 0.9;
    }
  }

  clear() {
    for (const s of this.sparks) {
      this.scene.remove(s.mesh);
      s.mesh.material.dispose();
    }
    this.sparks = [];
    for (const r of this.rings) {
      this.scene.remove(r.mesh);
      r.mesh.material.dispose();
    }
    this.rings = [];
  }
}
