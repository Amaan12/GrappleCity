import * as THREE from 'three';

const _delta = new THREE.Vector3();

/**
 * Port of Unity's GrappleGunAI.cs — implements real SpringJoint physics:
 * dead-zone between [minDistance, maxDistance], Hooke spring tension,
 * velocity damping along the rope axis, and massScale responsiveness.
 */
export class GrappleGunAI {
  constructor(gunTipTransform, onLatch = null) {
    this.gunTip = gunTipTransform;
    this.onLatch = onLatch;

    this.grapplePoint = new THREE.Vector3();
    this.grappleNormal = new THREE.Vector3(0, 1, 0);
    this._isGrappling = false;

    this.maxDistance = 0;
    this.minDistance = 0;
    this.initialDistance = 0;
  }

  isGrappling() {
    return this._isGrappling;
  }

  getGrapplePoint() {
    return this.grapplePoint;
  }

  getGunTipPosition(target) {
    return this.gunTip.getWorldPosition(target);
  }

  /**
   * Attaches the SpringJoint towards targetPoint (mirrors StartGrapple).
   */
  startGrapple(agentPosition, targetPoint, hitNormal, physicsConfig) {
    if (this._isGrappling) return;

    this.grapplePoint.copy(targetPoint);
    this.grappleNormal.copy(hitNormal);
    this._isGrappling = true;

    const distanceFromPoint = agentPosition.distanceTo(targetPoint);
    this.initialDistance = distanceFromPoint;
    this.maxDistance = distanceFromPoint * physicsConfig.maxDistanceRatio;
    this.minDistance = distanceFromPoint * physicsConfig.minDistanceRatio;

    if (this.onLatch) {
      this.onLatch(this.grapplePoint, this.grappleNormal);
    }
  }

  /**
   * Detaches the SpringJoint (mirrors StopGrapple).
   */
  stopGrapple() {
    if (!this._isGrappling) return;
    this._isGrappling = false;
  }

  /**
   * Applies the SpringJoint force directly into outForce for a single physics substep.
   * Mirrors Unity PhysX SpringJoint with autoConfigureConnectedAnchor = false.
   */
  computeSpringForce(agentPosition, agentVelocity, physicsConfig, outForce) {
    outForce.set(0, 0, 0);
    if (!this._isGrappling) return;

    _delta.subVectors(this.grapplePoint, agentPosition);
    const dist = _delta.length();
    if (dist < 0.0001) return;

    _delta.multiplyScalar(1 / dist); // unit vector from agent -> anchor

    // Update ratios live so adjusting sliders while swinging reacts instantaneously
    const maxD = this.initialDistance * physicsConfig.maxDistanceRatio;
    const minD = this.initialDistance * physicsConfig.minDistanceRatio;
    this.maxDistance = maxD;
    this.minDistance = minD;

    let stretch = 0;
    if (dist > maxD) {
      stretch = dist - maxD; // pull toward anchor
    } else if (dist < minD) {
      stretch = dist - minD; // push away from anchor
    } else {
      return; // slack dead-zone
    }

    const velAlong = agentVelocity.dot(_delta);
    const massScale = Math.max(0.12, physicsConfig.massScaleValue);
    // In Unity PhysX, smaller massScale increases effective spring responsiveness on the body
    const forceMag = (stretch * physicsConfig.springForce - velAlong * physicsConfig.damperValue) / massScale;
    outForce.copy(_delta).multiplyScalar(forceMag);
  }
}
