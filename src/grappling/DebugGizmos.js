import * as THREE from 'three';

/**
 * 3D visual recreation of Unity's OnDrawGizmos from GrapplerAI.cs & GrapplingQuery.cs:
 * - Spline path tube
 * - Blue sphere: closestPoint on spline
 * - Cyan sphere: lookaheadPoint on spline + connecting line
 * - Red/Green/Yellow rays: tangent (forward), planeUp, planeSide normal-plane axes
 * - Magenta sphere: desired sweep start point
 * - Green (hit) / Red (miss) query rays with wireframe start/end/hit spheres scaled to queryRadius
 */
export class DebugGizmos {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'DebugGizmos';
    this.scene.add(this.group);

    this.splineMesh = null;
    this.botGroups = [];

    // Shared geometries & materials for crisp fast gizmos
    this.markerGeo = new THREE.SphereGeometry(0.45, 10, 8);
    this.hitDotGeo = new THREE.SphereGeometry(0.32, 10, 8);
    this.wireSphereGeo = new THREE.IcosahedronGeometry(1, 1);

    this.closestMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, wireframe: true });
    this.lookaheadMat = new THREE.MeshBasicMaterial({ color: 0x06b6d4, wireframe: true });
    this.desiredMat = new THREE.MeshBasicMaterial({ color: 0xe879f9, wireframe: true });
    this.hitDotMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });

    this.hitWireMat = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      wireframe: true,
      transparent: true,
      opacity: 0.55,
    });
    this.missWireMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      wireframe: true,
      transparent: true,
      opacity: 0.35,
    });

    this.lineBlueCyan = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.75 });
    this.lineMagenta = new THREE.LineBasicMaterial({ color: 0xe879f9, transparent: true, opacity: 0.75 });
    this.lineRed = new THREE.LineBasicMaterial({ color: 0xff4444 });
    this.lineGreen = new THREE.LineBasicMaterial({ color: 0x22c55e });
    this.lineYellow = new THREE.LineBasicMaterial({ color: 0xfacc15 });
    this.lineMiss = new THREE.LineBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.6 });
    this.lineHit = new THREE.LineBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.9 });

    this.splineMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
  }

  rebuildSpline(curve) {
    if (this.splineMesh) {
      this.group.remove(this.splineMesh);
      this.splineMesh.geometry.dispose();
      this.splineMesh = null;
    }
    const tubeGeo = new THREE.TubeGeometry(curve, 160, 0.24, 6, curve.closed);
    this.splineMesh = new THREE.Mesh(tubeGeo, this.splineMat);
    this.group.add(this.splineMesh);
  }

  _ensureBotGizmos(count) {
    while (this.botGroups.length < count) {
      const g = new THREE.Group();

      const closest = new THREE.Mesh(this.markerGeo, this.closestMat);
      const lookahead = new THREE.Mesh(this.markerGeo, this.lookaheadMat);
      const desired = new THREE.Mesh(this.markerGeo, this.desiredMat);

      const closestToLook = this._makeLine(this.lineBlueCyan);
      const lookToDesired = this._makeLine(this.lineMagenta);
      const axisTang = this._makeLine(this.lineRed);
      const axisUp = this._makeLine(this.lineGreen);
      const axisSide = this._makeLine(this.lineYellow);

      // Dynamic A* path preview line (used in Chase mode)
      const pathGeo = new THREE.BufferGeometry();
      pathGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(32 * 3), 3));
      const pathLine = new THREE.Line(
        pathGeo,
        new THREE.LineBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.45 })
      );
      pathLine.visible = false;
      g.add(pathLine);

      // Pool up to 10 query rays per bot (matches max heightDivisions slider)
      const rays = [];
      for (let r = 0; r < 10; r++) {
        const rayLine = this._makeLine(this.lineMiss);
        const startSphere = new THREE.Mesh(this.wireSphereGeo, this.missWireMat);
        const endSphere = new THREE.Mesh(this.wireSphereGeo, this.missWireMat);
        const hitDot = new THREE.Mesh(this.hitDotGeo, this.hitDotMat);
        rayLine.visible = false;
        startSphere.visible = false;
        endSphere.visible = false;
        hitDot.visible = false;
        g.add(rayLine, startSphere, endSphere, hitDot);
        rays.push({ rayLine, startSphere, endSphere, hitDot });
      }

      g.add(closest, lookahead, desired, closestToLook, lookToDesired, axisTang, axisUp, axisSide);
      this.group.add(g);

      this.botGroups.push({
        group: g,
        closest,
        lookahead,
        desired,
        closestToLook,
        lookToDesired,
        axisTang,
        axisUp,
        axisSide,
        pathLine,
        rays,
      });
    }

    while (this.botGroups.length > count) {
      const removed = this.botGroups.pop();
      this.group.remove(removed.group);
    }
  }

  _makeLine(material) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    return new THREE.Line(geo, material);
  }

  _setLine(line, a, b) {
    const arr = line.geometry.attributes.position.array;
    arr[0] = a.x;
    arr[1] = a.y;
    arr[2] = a.z;
    arr[3] = b.x;
    arr[4] = b.y;
    arr[5] = b.z;
    line.geometry.attributes.position.needsUpdate = true;
  }

  _setRay(line, origin, dir, len) {
    const arr = line.geometry.attributes.position.array;
    arr[0] = origin.x;
    arr[1] = origin.y;
    arr[2] = origin.z;
    arr[3] = origin.x + dir.x * len;
    arr[4] = origin.y + dir.y * len;
    arr[5] = origin.z + dir.z * len;
    line.geometry.attributes.position.needsUpdate = true;
  }

  update(bots, gizmoConfig, selectedBotIndex, isChaseMode = false) {
    this.group.visible = gizmoConfig.enabled;
    if (!gizmoConfig.enabled) return;

    if (this.splineMesh) {
      this.splineMesh.visible = gizmoConfig.showSpline && !isChaseMode;
    }

    this._ensureBotGizmos(bots.length);

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      const bg = this.botGroups[i];
      const visible = bot.alive && (!gizmoConfig.onlySelectedBot || i === selectedBotIndex);
      bg.group.visible = visible;
      if (!visible) continue;

      // Per-bot dynamic A* path line in Chase mode
      if (isChaseMode && gizmoConfig.showSpline && bot.personalSampler) {
        const curve = bot.personalSampler.curve;
        const arr = bg.pathLine.geometry.attributes.position.array;
        const segs = 31;
        for (let k = 0; k <= segs; k++) {
          const p = curve.getPointAt(k / segs);
          arr[k * 3] = p.x;
          arr[k * 3 + 1] = p.y;
          arr[k * 3 + 2] = p.z;
        }
        bg.pathLine.geometry.attributes.position.needsUpdate = true;
        bg.pathLine.visible = true;
      } else {
        bg.pathLine.visible = false;
      }

      const showTargets = gizmoConfig.showTargets;
      bg.closest.visible = showTargets;
      bg.lookahead.visible = showTargets;
      bg.desired.visible = showTargets;
      bg.closestToLook.visible = showTargets;
      bg.lookToDesired.visible = showTargets;

      if (showTargets) {
        bg.closest.position.copy(bot.debugClosestPoint);
        bg.lookahead.position.copy(bot.debugLookaheadPoint);
        bg.desired.position.copy(bot.debugDesiredPoint);
        this._setLine(bg.closestToLook, bot.debugClosestPoint, bot.debugLookaheadPoint);
        this._setLine(bg.lookToDesired, bot.debugLookaheadPoint, bot.debugDesiredPoint);
      }

      const showAxes = gizmoConfig.showPlaneAxes;
      bg.axisTang.visible = showAxes;
      bg.axisUp.visible = showAxes;
      bg.axisSide.visible = showAxes;
      if (showAxes) {
        this._setRay(bg.axisTang, bot.debugLookaheadPoint, bot.debugTangent, 4.2);
        this._setRay(bg.axisUp, bot.debugLookaheadPoint, bot.debugPlaneUp, 4.2);
        this._setRay(bg.axisSide, bot.debugLookaheadPoint, bot.debugPlaneSide, 4.2);
      }

      // Query rays & SphereCast volume wireframes
      const history = bot.grapplingQuery.sweepHistory;
      for (let r = 0; r < bg.rays.length; r++) {
        const slot = bg.rays[r];
        if (!gizmoConfig.showQueryRays || r >= history.length) {
          slot.rayLine.visible = false;
          slot.startSphere.visible = false;
          slot.endSphere.visible = false;
          slot.hitDot.visible = false;
          continue;
        }

        const item = history[r];
        const drawR = item.radius > 0.05 ? item.radius : 0.45;
        slot.rayLine.visible = true;
        slot.rayLine.material = item.hit ? this.lineHit : this.lineMiss;
        this._setLine(slot.rayLine, item.start, item.hit ? item.hitPoint : item.end);

        slot.startSphere.visible = true;
        slot.startSphere.material = item.hit ? this.hitWireMat : this.missWireMat;
        slot.startSphere.position.copy(item.start);
        slot.startSphere.scale.setScalar(drawR);

        slot.endSphere.visible = true;
        slot.endSphere.material = item.hit ? this.hitWireMat : this.missWireMat;
        slot.endSphere.position.copy(item.hit ? item.hitPoint : item.end);
        slot.endSphere.scale.setScalar(drawR);

        slot.hitDot.visible = item.hit;
        if (item.hit) {
          slot.hitDot.position.copy(item.hitPoint);
        }
      }
    }
  }
}
