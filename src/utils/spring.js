/**
 * Exact port of Unity's Assets/FPS Playgrounds/Affax Grappling Rope Animation/Spring.cs
 * Drives the wavy oscillation of the grappling rope upon latching.
 */
export class Spring {
  constructor() {
    this.strength = 800;
    this.damper = 14;
    this.target = 0;
    this.velocity = 0;
    this.value = 0;
  }

  update(deltaTime) {
    // Substep slightly if deltaTime is large so high-strength springs never blow up
    const maxStep = 1 / 120;
    let remaining = Math.min(deltaTime, 0.05);
    while (remaining > 0) {
      const dt = Math.min(remaining, maxStep);
      const direction = this.target - this.value >= 0 ? 1 : -1;
      const force = Math.abs(this.target - this.value) * this.strength;
      this.velocity += (force * direction - this.velocity * this.damper) * dt;
      this.value += this.velocity * dt;
      remaining -= dt;
    }
  }

  reset() {
    this.velocity = 0;
    this.value = 0;
  }

  setValue(value) {
    this.value = value;
  }

  setTarget(target) {
    this.target = target;
  }

  setDamper(damper) {
    this.damper = damper;
  }

  setStrength(strength) {
    this.strength = strength;
  }

  setVelocity(velocity) {
    this.velocity = velocity;
  }
}
