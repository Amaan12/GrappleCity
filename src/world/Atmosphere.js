import * as THREE from 'three';

const PRESETS = {
  // Default: GTA 6 / Vice City Golden Hour — warm amber sun, rose-peach horizon scatter, azure zenith!
  warm: {
    skyTop: 0x1b457a,
    skyMid: 0x7b7ca8,
    skyHorizon: 0xf7b98f,
    skyGround: 0x4b4048,
    sunColor: 0xffd2a0,
    sunGlow: 0xff9f5a,
    sunDir: new THREE.Vector3(-0.62, 0.28, -0.73).normalize(),
    sunIntensity: 3.1,
    hemiSky: 0xffd4b5,
    hemiGround: 0x3b3342,
    hemiIntensity: 0.95,
    fillColor: 0x6ea8f5,
    fillIntensity: 0.65,
    rimColor: 0xffa87a,
    rimIntensity: 0.55,
    fogColor: 0xdfa98c,
    fogDensity: 0.00145,
    exposure: 1.02,
    cirrusStrength: 0.22,
  },
  // Photoreal Crisp High-Noon Architectural Daylight
  studio: {
    skyTop: 0x2a69b8,
    skyMid: 0x7cb2e6,
    skyHorizon: 0xdcebf7,
    skyGround: 0x9aa8b8,
    sunColor: 0xfff8ed,
    sunGlow: 0xffe4b8,
    sunDir: new THREE.Vector3(0.54, 0.72, 0.44).normalize(),
    sunIntensity: 2.85,
    hemiSky: 0xcbe4ff,
    hemiGround: 0x7f8892,
    hemiIntensity: 1.05,
    fillColor: 0x9bc4f2,
    fillIntensity: 0.5,
    rimColor: 0xffffff,
    rimIntensity: 0.35,
    fogColor: 0xcfe1f0,
    fogDensity: 0.0012,
    exposure: 1.02,
    cirrusStrength: 0.16,
  },
  // Cinematic Night Rain / Neo-Noir Vice Twilight
  dark: {
    skyTop: 0x050914,
    skyMid: 0x101c38,
    skyHorizon: 0x3b2a54,
    skyGround: 0x0a0e1a,
    sunColor: 0x9ec5ff,
    sunGlow: 0x818cf8,
    sunDir: new THREE.Vector3(0.45, 0.38, -0.81).normalize(),
    sunIntensity: 1.45,
    hemiSky: 0x4c629c,
    hemiGround: 0x141022,
    hemiIntensity: 0.85,
    fillColor: 0xf472b6,
    fillIntensity: 0.48,
    rimColor: 0x38bdf8,
    rimIntensity: 0.55,
    fogColor: 0x1c1933,
    fogDensity: 0.00165,
    exposure: 1.12,
    cirrusStrength: 0.12,
  },
};

/**
 * Photorealistic Rayleigh/Mie physical sky dome + real-time PMREM IBL environment baking,
 * so glass facades, brushed metal towers, ceramic spheres, and damp concrete all reflect
 * the actual sky & sunset colors cleanly — GTA 6 atmospheric quality with zero clutter.
 */
export class Atmosphere {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.envRenderTarget = null;

    this.skyUniforms = {
      uTopColor: { value: new THREE.Color(0x1b457a) },
      uMidColor: { value: new THREE.Color(0x7b7ca8) },
      uHorizonColor: { value: new THREE.Color(0xf7b98f) },
      uGroundColor: { value: new THREE.Color(0x4b4048) },
      uSunDir: { value: new THREE.Vector3(-0.62, 0.28, -0.73).normalize() },
      uSunColor: { value: new THREE.Color(0xffd2a0) },
      uSunGlow: { value: new THREE.Color(0xff9f5a) },
      uCirrusStrength: { value: 0.22 },
      uTime: { value: 0 },
    };

    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGroundColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSunGlow;
        uniform float uCirrusStrength;
        uniform float uTime;
        varying vec3 vWorldDir;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p *= 2.03;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = dir.y;

          // Physical multi-stop Rayleigh zenith-to-horizon scatter
          vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.28, max(h, 0.0)));
          col = mix(col, uTopColor, smoothstep(0.22, 0.85, max(h, 0.0)));

          // Smooth lower hemisphere ground bounce for crisp IBL reflections
          if (h < 0.0) {
            col = mix(uHorizonColor * 0.72, uGroundColor, smoothstep(0.0, -0.35, h));
          }

          // Forward Mie scattering halo around the sun
          vec3 sunDir = normalize(uSunDir);
          float cosTheta = max(dot(dir, sunDir), 0.0);
          float horizonBand = exp(-abs(h) * 6.0);
          col += uSunGlow * pow(cosTheta, 4.0) * (0.28 + 0.34 * horizonBand);
          col += uSunColor * pow(cosTheta, 28.0) * 0.55;
          // Crisp HDR solar disc (triggers subtle selective bloom!)
          col += uSunColor * smoothstep(0.9986, 0.9996, cosTheta) * 3.8;

          // Subtle high-altitude silky cirrus haze wisps (zero blocky cloud clutter!)
          if (h > 0.03) {
            vec2 uv = dir.xz / (h + 0.18) * 1.15 + vec2(uTime * 0.004, uTime * 0.0018);
            float c = fbm(uv * 2.1);
            float wisp = smoothstep(0.48, 0.82, c) * smoothstep(0.03, 0.24, h) * (1.0 - smoothstep(0.65, 0.95, h));
            vec3 cloudCol = mix(uHorizonColor, uSunColor * 1.15, pow(cosTheta, 3.0) * 0.65);
            col = mix(col, cloudCol, wisp * uCirrusStrength);
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.skyMat = skyMat;
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), skyMat);
    scene.add(this.skyDome);

    // Offscreen mini-scene holding a clone of the sky dome for instant clean PMREM baking
    this._envScene = new THREE.Scene();
    this._envSky = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 16), skyMat);
    this._envScene.add(this._envSky);

    // Silky exponential aerial perspective fog matching the horizon Mie color
    this.fog = new THREE.FogExp2(0xdfa98c, 0.00145);
    scene.fog = this.fog;

    // Cinematic 3-point lighting rig
    this.hemiLight = new THREE.HemisphereLight(0xffd4b5, 0x3b3342, 0.95);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffd2a0, 3.1);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.radius = 2.6;
    this.sunLight.shadow.camera.near = 25;
    this.sunLight.shadow.camera.far = 760;
    const s = 240;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = s;
    this.sunLight.shadow.camera.bottom = -s;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.05;
    scene.add(this.sunLight);

    // Cool opposite sky bounce fill light
    this.fillLight = new THREE.DirectionalLight(0x6ea8f5, 0.65);
    this.fillLight.position.set(140, 110, 160);
    scene.add(this.fillLight);

    // Subtle warm low horizon rim bounce light
    this.rimLight = new THREE.DirectionalLight(0xffa87a, 0.55);
    this.rimLight.position.set(-160, 45, 130);
    scene.add(this.rimLight);

    this.apply('warm');
  }

  _bakeEnvironment() {
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
    }
    this.envRenderTarget = this.pmremGenerator.fromScene(this._envScene, 0.035);
    this.scene.environment = this.envRenderTarget.texture;
  }

  apply(mode = 'warm') {
    const p = PRESETS[mode] || PRESETS.warm;

    this.skyUniforms.uTopColor.value.setHex(p.skyTop);
    this.skyUniforms.uMidColor.value.setHex(p.skyMid);
    this.skyUniforms.uHorizonColor.value.setHex(p.skyHorizon);
    this.skyUniforms.uGroundColor.value.setHex(p.skyGround);
    this.skyUniforms.uSunDir.value.copy(p.sunDir);
    this.skyUniforms.uSunColor.value.setHex(p.sunColor);
    this.skyUniforms.uSunGlow.value.setHex(p.sunGlow);
    this.skyUniforms.uCirrusStrength.value = p.cirrusStrength;

    this.sunLight.color.setHex(p.sunColor);
    this.sunLight.intensity = p.sunIntensity;
    this.sunLight.position.copy(p.sunDir).multiplyScalar(280);

    this.hemiLight.color.setHex(p.hemiSky);
    this.hemiLight.groundColor.setHex(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;

    this.fillLight.color.setHex(p.fillColor);
    this.fillLight.intensity = p.fillIntensity;

    this.rimLight.color.setHex(p.rimColor);
    this.rimLight.intensity = p.rimIntensity;

    this.fog.color.setHex(p.fogColor);
    this.fog.density = p.fogDensity;

    this.renderer.toneMappingExposure = p.exposure;

    // Re-bake real sky reflections onto all glass/metal/concrete/ceramic surfaces!
    this._bakeEnvironment();
  }

  update(dt) {
    this.skyUniforms.uTime.value += dt;
  }
}
