import * as THREE from 'three';
import { Spring } from '../utils/spring.js';

/**
 * Exact port of Unity's GrapplingRopeAI.cs, upgraded from a 1px LineRenderer
 * to a glowing 3D cylindrical ribbon mesh with sinusoidal spring wave oscillation!
 */
export class GrapplingRopeAI {
  constructor(scene, grappleGun, colorHex = 0x38bdf8) {
    this.scene = scene;
    this.grappleGun = grappleGun;
    this.spring = new Spring();
    this.spring.setTarget(0);

    this.currentGrapplePosition = new THREE.Vector3();
    this.wasGrappling = false;

    this.radialSegments = 6;
    this.maxQuality = 160;

    // Pre-allocated dynamic BufferGeometry for zero GC pressure during animation
    const maxVerts = (this.maxQuality + 1) * (this.radialSegments + 1);
    const maxIndices = this.maxQuality * this.radialSegments * 6;
    this.positions = new Float32Array(maxVerts * 3);
    this.indices = new Uint16Array(maxIndices);

    let ptr = 0;
    for (let i = 0; i < this.maxQuality; i++) {
      for (let j = 0; j < this.radialSegments; j++) {
        const a = i * (this.radialSegments + 1) + j;
        const b = a + this.radialSegments + 1;
        const c = b + 1;
        const d = a + 1;
        this.indices[ptr++] = a;
        this.indices[ptr++] = b;
        this.indices[ptr++] = d;
        this.indices[ptr++] = b;
        this.indices[ptr++] = c;
        this.indices[ptr++] = d;
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(this.indices, 1));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.MeshStandardMaterial({
      color: colorHex,
      roughness: 0.45,
      metalness: 0.1,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.scene.add(this.mesh);

    // Clean minimalist anchor dot at wall contact point
    this.anchorMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 12, 10),
      new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.4,
        metalness: 0.1,
      })
    );
    this.anchorMesh.visible = false;
    this.scene.add(this.anchorMesh);

    // Reusable scratch vectors
    this._gunTip = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._pt = new THREE.Vector3();
    this._prevPt = new THREE.Vector3();
    this._segTang = new THREE.Vector3();
    this._ringU = new THREE.Vector3();
    this._ringV = new THREE.Vector3();
    this._spinePts = Array.from({ length: this.maxQuality + 1 }, () => new THREE.Vector3());
  }

  /** Smooth bell curve matching Unity AnimationCurve((0,0,0,4), (0.5,1,0,0), (1,0,-4,0)). */
  _bellCurve(t) {
    return Math.sin(t * Math.PI);
  }

  update(dt, ropeConfig) {
    const isGrappling = this.grappleGun.isGrappling();
    this.grappleGun.getGunTipPosition(this._gunTip);

    if (!isGrappling) {
      this.wasGrappling = false;
      this.currentGrapplePosition.copy(this._gunTip);
      this.spring.reset();
      this.mesh.visible = false;
      this.anchorMesh.visible = false;
      return;
    }

    if (!this.wasGrappling) {
      this.spring.setVelocity(ropeConfig.velocity);
      this.currentGrapplePosition.copy(this._gunTip);
    }
    this.wasGrappling = true;

    this.spring.setDamper(ropeConfig.damper);
    this.spring.setStrength(ropeConfig.strength);
    this.spring.update(dt);

    const grapplePoint = this.grappleGun.getGrapplePoint();

    // Smoothly interpolate rope tip towards target (matches Time.deltaTime * 12f)
    const lerpT = Math.min(1, dt * ropeConfig.shootSpeed);
    this.currentGrapplePosition.lerp(grapplePoint, lerpT);

    this._dir.subVectors(grapplePoint, this._gunTip);
    const totalLen = this._dir.length();
    if (totalLen < 0.05) {
      this.mesh.visible = false;
      return;
    }
    this._dir.multiplyScalar(1 / totalLen);

    // Perpendicular axis matching Quaternion.LookRotation(direction) * Vector3.up
    if (Math.abs(this._dir.dot(this._worldUp)) > 0.98) {
      this._side.set(1, 0, 0).cross(this._dir).normalize();
    } else {
      this._side.crossVectors(this._dir, this._worldUp).normalize();
    }
    this._up.crossVectors(this._side, this._dir).normalize();

    const quality = Math.max(12, Math.min(this.maxQuality, Math.round(ropeConfig.quality)));
    const waveCount = ropeConfig.waveCount;
    const waveHeight = ropeConfig.waveHeight;
    const springVal = this.spring.value;
    const radius = ropeConfig.thickness;

    // 1. Compute spine points along the wavy rope
    for (let i = 0; i <= quality; i++) {
      const delta = i / quality;
      const curveMult = this._bellCurve(delta);
      const waveOffset = Math.sin(delta * waveCount * Math.PI) * springVal * waveHeight * curveMult;

      const sp = this._spinePts[i];
      sp.lerpVectors(this._gunTip, this.currentGrapplePosition, delta);
      sp.addScaledVector(this._up, waveOffset);
    }

    // 2. Extrude 3D tube vertices around the spine
    const radial = this.radialSegments;
    let vIdx = 0;
    for (let i = 0; i <= quality; i++) {
      const p = this._spinePts[i];
      if (i < quality) {
        this._segTang.subVectors(this._spinePts[i + 1], p);
      } else {
        this._segTang.subVectors(p, this._spinePts[i - 1]);
      }
      if (this._segTang.lengthSq() < 1e-6) {
        this._segTang.copy(this._dir);
      } else {
        this._segTang.normalize();
      }

      if (Math.abs(this._segTang.dot(this._up)) > 0.95) {
        this._ringU.crossVectors(this._segTang, this._side).normalize();
      } else {
        this._ringU.crossVectors(this._segTang, this._up).normalize();
      }
      this._ringV.crossVectors(this._segTang, this._ringU).normalize();

      // Taper slightly at very ends for sleek look
      const endFade = 0.8 + 0.3 * Math.sin((i / quality) * Math.PI);
      const r = radius * endFade;

      for (let j = 0; j <= radial; j++) {
        const theta = (j / radial) * Math.PI * 2;
        const cos = Math.cos(theta) * r;
        const sin = Math.sin(theta) * r;
        this.positions[vIdx++] = p.x + this._ringU.x * cos + this._ringV.x * sin;
        this.positions[vIdx++] = p.y + this._ringU.y * cos + this._ringV.y * sin;
        this.positions[vIdx++] = p.z + this._ringU.z * cos + this._ringV.z * sin;
      }
    }

    this.posAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, quality * radial * 6);
    this.geometry.computeVertexNormals();
    this.mesh.visible = true;

    this.anchorMesh.position.copy(this.currentGrapplePosition);
    this.anchorMesh.rotation.y += dt * 4.2;
    this.anchorMesh.visible = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.scene.remove(this.anchorMesh);
    this.geometry.dispose();
    this.material.dispose();
    this.anchorMesh.geometry.dispose();
    this.anchorMesh.material.dispose();
  }
}
