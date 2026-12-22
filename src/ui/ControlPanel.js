import { KINETIC_SOUNDS, MELEE_SOUNDS, KILL_SOUNDS } from '../config.js';

/**
 * Tabbed studio control panel with live sliders mirroring every Unity script field:
 * - Raycast (GrapplerAI & GrapplingQuery)
 * - Physics (GrappleGunAI SpringJoint & swing timing)
 * - City (CityGenerator + atmosphere + spline pattern + bot count)
 * - Rope (GrapplingRopeAI + Spring.cs oscillation)
 * - Gizmos (DebugGizmos visibility)
 */
export class ControlPanel {
  constructor(config, callbacks) {
    this.config = config;
    this.cb = callbacks;
    this.activeTab = 'combat';

    this.panelEl = document.getElementById('control-panel');
    this.bodyEl = document.getElementById('panel-body');
    this.closeBtn = document.getElementById('btn-panel-close');
    this.guestLockBanner = document.getElementById('guest-lock-banner');
    this.guestLocked = false;

    // Always start collapsed — opened cleanly from Main Menu, Settings button, or Tab
    this.setCollapsed(true);

    this.closeBtn.addEventListener('click', () => {
      if (this.cb.onClose) this.cb.onClose();
      else this.setCollapsed(true);
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        this.render();
      });
    });

    document.getElementById('btn-reset-bots').addEventListener('click', () => {
      if (!this.guestLocked) this.cb.onResetBots();
    });
    document.getElementById('btn-reset-all').addEventListener('click', () => {
      if (!this.guestLocked) this.cb.onResetDefaults();
    });

    this.render();
  }

  setGuestLocked(locked) {
    this.guestLocked = Boolean(locked);
    if (this.guestLockBanner) {
      this.guestLockBanner.classList.toggle('hidden', !this.guestLocked);
    }
    const resetBtn = document.getElementById('btn-reset-bots');
    const defaultsBtn = document.getElementById('btn-reset-all');
    if (resetBtn) resetBtn.classList.toggle('guest-locked', this.guestLocked);
    if (defaultsBtn) defaultsBtn.classList.toggle('guest-locked', this.guestLocked);
    this.render();
  }

  _notifySettingChange() {
    if (this.cb.onSettingChange) this.cb.onSettingChange();
  }

  isCollapsed() {
    return this.panelEl.classList.contains('collapsed');
  }

  setCollapsed(collapsed) {
    this.panelEl.classList.toggle('collapsed', collapsed);
  }

  syncConfig(newConfig) {
    this.config = newConfig;
    this.render();
  }

  render() {
    this.bodyEl.innerHTML = '';

    switch (this.activeTab) {
      case 'combat':
        this._renderCombatTab();
        break;
      case 'bots':
        this._renderBotsTab();
        break;
      case 'query':
        this._renderQueryTab();
        break;
      case 'physics':
        this._renderPhysicsTab();
        break;
      case 'city':
        this._renderCityTab();
        break;
      case 'rope':
        this._renderRopeTab();
        break;
      case 'gizmos':
        this._renderGizmosTab();
        break;
    }
  }

  _renderBotsTab() {
    const s = this.config.sim;
    const ai = this.config.ai;

    this._section('Spawning & Count');
    this._slider('Bot Count', s, 'botCount', 0, 24, 1, '', () => {
      this.cb.onBotCountChange();
      this._notifySettingChange();
    }, true);

    const row = document.createElement('div');
    row.className = 'ctrl-row' + (this.guestLocked ? ' guest-locked' : '');
    const subBtn = document.createElement('button');
    subBtn.className = 'ctrl-action-btn';
    subBtn.textContent = '−1 Bot';
    subBtn.addEventListener('click', () => {
      s.botCount = Math.max(0, s.botCount - 1);
      this.cb.onBotCountChange();
      this._notifySettingChange();
      this.render();
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'ctrl-action-btn';
    addBtn.textContent = '+1 Bot';
    addBtn.addEventListener('click', () => {
      s.botCount = Math.min(24, s.botCount + 1);
      this.cb.onBotCountChange();
      this._notifySettingChange();
      this.render();
    });
    const respawnBtn = document.createElement('button');
    respawnBtn.className = 'ctrl-action-btn';
    respawnBtn.textContent = 'Respawn All';
    respawnBtn.addEventListener('click', () => this.cb.onResetBots());
    row.append(subBtn, addBtn, respawnBtn);
    this.bodyEl.appendChild(row);

    this._slider('Respawn Timer', ai, 'respawnDelay', 0.5, 12, 0.5, 's', null, true);
    this._slider('Bot Max HP', ai, 'maxHp', 25, 250, 25, '', null, true);

    this._section('Smart AI Tactics');
    this._slider('Aim Lead', ai, 'aimLead', 0, 1.0, 0.05, '', null, true);
    this._slider('Flank Spread', ai, 'flankSpread', 0, 40, 2, 'm', null, true);
    this._toggle('Smart Rusher Bots', ai, 'smartRush', null, true);

    this._section('Navigation & Height');
    this._slider('Bot Climb Speed', ai, 'climbSpeed', 1, 28, 0.5, 'm/s', null, true);
    this._slider('Repath Interval', ai, 'repathInterval', 0.1, 1.5, 0.05, 's', null, true);

    this._section('Bot Shooting');
    this._slider('Fire Cooldown', ai, 'fireCooldown', 0.3, 3.0, 0.05, 's', null, true);
    this._slider('Projectile Speed', ai, 'projectileSpeed', 25, 180, 5, 'm/s', null, true);
    this._slider('Shoot Range', ai, 'shootRange', 25, 200, 5, 'm', null, true);
    this._slider('Spread', ai, 'spreadDeg', 0, 14, 0.5, '°', null, true);
    this._slider('Bot Damage', ai, 'damage', 2, 40, 2, '', null, true);
    this._slider('Bot Knockback', ai, 'knockback', 0, 38, 1, '', null, true);

    this._section('Bot Melee');
    this._slider('Melee Range', ai, 'meleeRange', 3, 15, 0.5, 'm', null, true);
    this._slider('Melee Damage', ai, 'meleeDamage', 5, 60, 2, '', null, true);
    this._slider('Melee Knockback', ai, 'meleeKnockback', 0, 70, 2, '', null, true);
    this._slider('Melee Cooldown', ai, 'meleeCooldown', 0.4, 3.0, 0.1, 's', null, true);
  }

  _renderCombatTab() {
    const s = this.config.sim;
    const pl = this.config.player;

    this._section('Game Mode & Quick Actions');
    this._segmented(
      'Mode',
      s,
      'mode',
      [
        { value: 'chase', label: 'Chase Me (TPS)' },
        { value: 'spline', label: 'Spline Loop' },
      ],
      () => {
        this.cb.onModeChange();
        this._notifySettingChange();
        this.render();
      },
      true
    );

    if (s.mode === 'spline') {
      this._segmented(
        'Spline Camera',
        s,
        'cameraMode',
        [
          { value: 'overview', label: 'Overview' },
          { value: 'follow', label: 'Follow' },
          { value: 'chase', label: 'Chase' },
        ],
        (val) => this.cb.onCameraModeChange && this.cb.onCameraModeChange(val)
      );
      const camRow = document.createElement('div');
      camRow.className = 'ctrl-row';
      const nextBotBtn = document.createElement('button');
      nextBotBtn.className = 'ctrl-action-btn';
      nextBotBtn.textContent = 'Next Bot (C)';
      nextBotBtn.addEventListener('click', () => this.cb.onCycleBot && this.cb.onCycleBot());
      camRow.appendChild(nextBotBtn);
      this.bodyEl.appendChild(camRow);
    }

    const qRow = document.createElement('div');
    qRow.className = 'ctrl-row';
    const newCityBtn = document.createElement('button');
    newCityBtn.className = 'ctrl-action-btn' + (this.guestLocked ? ' guest-locked' : '');
    newCityBtn.textContent = 'New City Seed';
    newCityBtn.addEventListener('click', () => {
      if (this.guestLocked) return;
      this.config.city.seed = Math.floor(Math.random() * 998) + 1;
      this.cb.onRebuildCity();
      this._notifySettingChange();
    });
    const gizmoBtn = document.createElement('button');
    gizmoBtn.className = 'ctrl-action-btn';
    gizmoBtn.textContent = this.config.gizmos.enabled ? 'Gizmos: ON' : 'Gizmos: OFF';
    gizmoBtn.addEventListener('click', () => {
      this.config.gizmos.enabled = !this.config.gizmos.enabled;
      this.cb.onGizmoToggle();
      this.render();
    });
    qRow.append(newCityBtn, gizmoBtn);
    this.bodyEl.appendChild(qRow);

    this._section('Player Loadout');
    this._segmented(
      'Active Sniper (1 at a time)',
      pl,
      'selectedSniper',
      [
        { value: 'rail', label: 'Rail (Energy)' },
        { value: 'kinetic', label: 'Kinetic (FPS)' },
      ],
      (val) => this.cb.onSelectSniper && this.cb.onSelectSniper(val)
    );
    this._toggle('Enable Rifle (Deprecated)', pl, 'enableRifle', () => {
      this.cb.onDeprecatedRifleChange && this.cb.onDeprecatedRifleChange();
      this._notifySettingChange();
      this.render();
    }, true);
    this._toggle('Sniper 1-Shot Kill', pl, 'railOneShot', null, true);
    if (pl.enableRifle) {
      this._slider('Rifle Speed', pl, 'projectileSpeed', 80, 420, 10, 'm/s', null, true);
      this._slider('Rifle Fire Rate', pl, 'fireCooldown', 0.05, 0.35, 0.01, 's', null, true);
      this._slider('Rifle Damage', pl, 'damage', 5, 50, 5, '', null, true);
      this._slider('Rifle Knockback', pl, 'knockback', 0, 35, 1, '', null, true);
    }
    this._slider('Rail Cooldown', pl, 'railCooldown', 0.2, 1.8, 0.02, 's', null, true);
    this._slider('Rail Damage', pl, 'railDamage', 25, 150, 5, '', null, true);
    this._slider('Rail Knockback', pl, 'railKnockback', 0, 65, 1, '', null, true);
    this._slider('Kinetic Cooldown', pl, 'kineticCooldown', 0.25, 2.0, 0.02, 's', null, true);
    this._slider('Kinetic Damage', pl, 'kineticDamage', 25, 160, 5, '', null, true);
    this._slider('Kinetic Knockback', pl, 'kineticKnockback', 0, 70, 1, '', null, true);
    this._select(
      'Kinetic Sound (13 CC0 Options)',
      pl,
      'kineticSound',
      KINETIC_SOUNDS.map((k) => ({ value: k.id, label: k.label })),
      () => this.cb.onPreviewKinetic && this.cb.onPreviewKinetic(),
      () => this.cb.onPreviewKinetic && this.cb.onPreviewKinetic()
    );

    this._section('Sword Melee (F)');
    this._select(
      'Melee Sound (6 Options)',
      pl,
      'swordSound',
      MELEE_SOUNDS.map((m) => ({ value: m.id, label: m.label })),
      () => this.cb.onPreviewMelee && this.cb.onPreviewMelee(),
      () => this.cb.onPreviewMelee && this.cb.onPreviewMelee()
    );
    this._slider('Sword Range', pl, 'swordRange', 4, 16, 0.5, 'm', null, true);
    this._slider('Sword Damage', pl, 'swordDamage', 25, 200, 5, '', null, true);
    this._slider('Sword Knockback', pl, 'swordKnockback', 10, 80, 2, '', null, true);
    this._slider('Sword Cooldown', pl, 'swordCooldown', 0.2, 1.2, 0.05, 's', null, true);
    this._slider('Sword Lunge', pl, 'swordLunge', 0, 28, 1, '', null, true);

    this._section('Player Health & Regen');
    this._toggle('Enable HP Regen', pl, 'regenEnabled', null, true);
    this._slider('Regen Delay', pl, 'regenDelay', 0.5, 10, 0.25, 's', null, true);
    this._slider('HP Per Tick', pl, 'regenAmount', 2, 40, 2, '', null, true);
    this._slider('Tick Interval', pl, 'regenInterval', 0.15, 2.0, 0.05, 's', null, true);

    this._section('Player Movement');
    this._slider('Move Speed', pl, 'moveSpeed', 10, 80, 1, '', null, true);
    this._slider('Acceleration', pl, 'accelMult', 0.5, 4.0, 0.1, '×', null, true);
    this._slider('Grapple W Boost', pl, 'grappleSwingBoost', 0, 90, 2, '', null, true);
    this._slider('Grapple Force', pl, 'springForce', 20, 100, 1, '', null, true);
    this._slider('Mouse Sensitivity', pl, 'mouseSensitivity', 0.0008, 0.006, 0.0002, '');
    this._toggle('Invert Mouse Y', pl, 'invertY');

    this._section('Audio');
    this._toggle('Sound Effects', this.config.audio, 'enabled', () => this.cb.onAudioChange && this.cb.onAudioChange());
    this._slider('Master Volume', this.config.audio, 'volume', 0, 1, 0.05, '', () => this.cb.onAudioChange && this.cb.onAudioChange());
    this._slider('Ambience Volume', this.config.audio, 'ambienceVolume', 0, 0.6, 0.02, '', () => this.cb.onAudioChange && this.cb.onAudioChange());
    this._select(
      'Death / Kill Sound (8 Options)',
      this.config.audio,
      'killSound',
      KILL_SOUNDS.map((k) => ({ value: k.id, label: k.label })),
      () => this.cb.onPreviewKill && this.cb.onPreviewKill(),
      () => this.cb.onPreviewKill && this.cb.onPreviewKill()
    );
  }

  _renderQueryTab() {
    const q = this.config.query;
    const s = this.config.sim;
    this._note(
      'Matches GrapplerAI.cs & GrapplingQuery.cs: projects a normal plane ahead along the spline, alternates left/right, and sweeps SphereCasts (or Raycast when radius = 0) across height divisions.'
    );
    this._section('Normal Plane Sweep');
    this._slider('Look-Ahead Distance', q, 'lookAheadDistance', 1, 32, 0.5, 'm', null, true);
    this._slider('Min Query Height', q, 'minQueryHeight', -6, 24, 0.5, 'm', null, true);
    this._slider('Max Query Height', q, 'maxQueryHeight', 0, 38, 0.5, 'm', null, true);
    this._slider('Height Divisions', q, 'heightDivisions', 1, 10, 1, '', null, true);
    this._slider('Distance Depth', q, 'distanceDepth', 5, 50, 1, 'm', null, true);
    this._slider('Query Radius', q, 'queryRadius', 0, 4.5, 0.1, 'm', () => {
      this.cb.onQueryModeChange();
    }, true);

    this._section('Navigation Spline');
    this._segmented(
      'Spline Pattern',
      s,
      'splinePattern',
      [
        { value: 'loop', label: 'Loop' },
        { value: 'figure8', label: 'Fig-8' },
        { value: 'canyon', label: 'Canyon' },
        { value: 'zigzag', label: 'ZigZag' },
      ],
      () => this.cb.onRebuildSpline(),
      true
    );
    this._slider('Spline Height', s, 'splineHeight', 14, 62, 1, 'm', () => this.cb.onRebuildSpline(), true);
    this._toggle('Loop Spline (Closed)', s, 'loopSpline', () => this.cb.onRebuildSpline(), true);
  }

  _renderPhysicsTab() {
    const p = this.config.physics;
    const s = this.config.sim;
    this._section('SpringJoint (GrappleGunAI)');
    this._slider('Spring Force', p, 'springForce', 5, 110, 1, '', null, true);
    this._slider('Damper', p, 'damperValue', 0, 20, 0.25, '', null, true);
    this._slider('Mass Scale', p, 'massScaleValue', 0.2, 2.0, 0.05, '', null, true);
    this._slider('Max Distance Ratio', p, 'maxDistanceRatio', 0.1, 1.0, 0.005, '', null, true);
    this._slider('Min Distance Ratio', p, 'minDistanceRatio', 0.0, 0.6, 0.01, '', null, true);

    this._section('Swing Timing & Push');
    this._slider('Min Swing Duration', p, 'minSwingDuration', 0.05, 2.0, 0.05, 's', null, true);
    this._slider('Max Swing Duration', p, 'maxSwingDuration', 0.3, 5.0, 0.1, 's', null, true);
    this._slider('Release Offset', p, 'releaseOffset', -5, 10, 0.1, 'm', null, true);
    this._slider('Forward Push Force', p, 'forwardPushForce', 0, 45, 0.5, '', null, true);

    this._section('World & Agents');
    this._slider('Bot Count', s, 'botCount', 0, 24, 1, '', () => this.cb.onBotCountChange(), true);
    this._slider('Gravity', p, 'gravity', 2, 24, 0.2, 'm/s²', null, true);
    this._slider('Linear Damping', p, 'linearDamping', 0, 2.0, 0.05, '', null, true);
    this._slider('Time Scale', s, 'timeScale', 0.1, 2.0, 0.05, '×', null, true);
    this._toggle('Building Collisions', p, 'enableCollision', null, true);
  }

  _renderCityTab() {
    const c = this.config.city;
    const rebuild = () => this.cb.onRebuildCity();

    this._section('Lighting & Mood');
    this._segmented(
      'Atmosphere',
      c,
      'atmosphere',
      [
        { value: 'warm', label: 'Vice Gold' },
        { value: 'studio', label: 'Noon' },
        { value: 'dark', label: 'Night Rain' },
      ],
      () => this.cb.onAtmosphereChange(),
      true
    );

    this._section('Procedural Grid (CityGenerator)');
    this._slider('Grid Width (X)', c, 'gridWidth', 2, 12, 1, '', rebuild, true);
    this._slider('Grid Depth (Z)', c, 'gridDepth', 2, 12, 1, '', rebuild, true);
    this._slider('Building Width', c, 'buildingWidth', 8, 36, 1, 'm', rebuild, true);
    this._slider('Building Depth', c, 'buildingDepth', 8, 36, 1, 'm', rebuild, true);
    this._slider('Min Height', c, 'minHeight', 18, 140, 1, 'm', rebuild, true);
    this._slider('Max Height', c, 'maxHeight', 24, 180, 1, 'm', rebuild, true);
    this._slider('Street Gap X', c, 'streetGapX', 10, 44, 1, 'm', rebuild, true);
    this._slider('Street Gap Z', c, 'streetGapZ', 10, 44, 1, 'm', rebuild, true);
    this._slider('Seed', c, 'seed', 1, 999, 1, '', rebuild, true);

    const row = document.createElement('div');
    row.className = 'ctrl-row' + (this.guestLocked ? ' guest-locked' : '');
    const randBtn = document.createElement('button');
    randBtn.className = 'ctrl-action-btn';
    randBtn.textContent = 'Randomize Seed';
    randBtn.addEventListener('click', () => {
      c.seed = Math.floor(Math.random() * 998) + 1;
      rebuild();
      this._notifySettingChange();
      this.render();
    });
    row.appendChild(randBtn);
    this.bodyEl.appendChild(row);

    this._toggle('Holes, Bridges & Variety', c, 'structured', rebuild, true);
    this._toggle('Street Centerline Guides', c, 'showProps', rebuild, true);
  }

  _renderRopeTab() {
    const r = this.config.rope;
    this._note(
      'Direct port of GrapplingRopeAI.cs & Spring.cs: sinusoidal wave modulated by a damped spring and bell-curve envelope.'
    );
    this._section('Wave Spring Oscillation');
    this._slider('Wave Strength', r, 'strength', 200, 2600, 25, '', null, true);
    this._slider('Wave Damper', r, 'damper', 2, 36, 0.5, '', null, true);
    this._slider('Initial Velocity', r, 'velocity', 2, 45, 0.5, '', null, true);
    this._slider('Wave Count', r, 'waveCount', 1, 12, 0.5, '', null, true);
    this._slider('Wave Height', r, 'waveHeight', 0, 10.0, 0.25, 'm', null, true);

    this._section('Cable Geometry');
    this._slider('Rope Quality', r, 'quality', 16, 150, 2, ' seg', null, true);
    this._slider('Shoot Speed', r, 'shootSpeed', 4, 30, 0.5, '', null, true);
    this._slider('Cable Thickness', r, 'thickness', 0.04, 0.28, 0.01, 'm', null, true);
  }

  _renderGizmosTab() {
    const g = this.config.gizmos;
    const s = this.config.sim;
    this._section('Scene View Gizmos');
    this._toggle('Enable Gizmos', g, 'enabled', () => this.cb.onGizmoToggle());
    this._toggle('Only Selected Bot', g, 'onlySelectedBot');
    this._toggle('Show Spline Path', g, 'showSpline');
    this._toggle('Show Query SphereCasts', g, 'showQueryRays');
    this._toggle('Show Normal Plane Axes', g, 'showPlaneAxes');
    this._toggle('Show Closest & Lookahead', g, 'showTargets');

    this._section('Camera');
    this._toggle('Auto-Orbit Overview', s, 'autoOrbit');

    this._section('Color Legend');
    const legend = document.createElement('div');
    legend.className = 'gizmo-legend';
    const items = [
      ['#3b82f6', 'Closest point'],
      ['#06b6d4', 'Look-ahead'],
      ['#e879f9', 'Desired start'],
      ['#22c55e', 'Hit / PlaneUp'],
      ['#ef4444', 'Miss / Tangent'],
      ['#facc15', 'PlaneSide'],
    ];
    for (const [col, label] of items) {
      const el = document.createElement('div');
      el.className = 'legend-item';
      el.innerHTML = `<span class="legend-dot" style="background:${col}"></span><span>${label}</span>`;
      legend.appendChild(el);
    }
    this.bodyEl.appendChild(legend);
  }

  _section(title) {
    const el = document.createElement('div');
    el.className = 'ctrl-section-title';
    el.textContent = title;
    this.bodyEl.appendChild(el);
  }

  _note(text) {
    const el = document.createElement('div');
    el.className = 'ctrl-note';
    el.textContent = text;
    this.bodyEl.appendChild(el);
  }

  _slider(label, obj, key, min, max, step, unit = '', onChange = null, isShared = false) {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl-slider' + (isShared && this.guestLocked ? ' guest-locked' : '');

    const head = document.createElement('div');
    head.className = 'ctrl-slider-head';

    const lbl = document.createElement('span');
    lbl.className = 'ctrl-label';
    lbl.textContent = label;

    const valEl = document.createElement('span');
    valEl.className = 'ctrl-val';
    const format = (v) => {
      const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
      return `${Number(v).toFixed(decimals)}${unit}`;
    };
    valEl.textContent = format(obj[key]);

    head.append(lbl, valEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = min;
    input.max = max;
    input.step = step;
    input.value = obj[key];

    input.addEventListener('input', () => {
      if (isShared && this.guestLocked) return;
      const v = parseFloat(input.value);
      obj[key] = v;
      valEl.textContent = format(v);
      if (onChange) onChange(v);
      if (isShared) this._notifySettingChange();
    });

    wrap.append(head, input);
    this.bodyEl.appendChild(wrap);
  }

  _toggle(label, obj, key, onChange = null, isShared = false) {
    const wrap = document.createElement('label');
    wrap.className = 'ctrl-toggle' + (isShared && this.guestLocked ? ' guest-locked' : '');

    const text = document.createElement('span');
    text.textContent = label;

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = Boolean(obj[key]);

    const sw = document.createElement('span');
    sw.className = 'toggle-switch';

    input.addEventListener('change', () => {
      if (isShared && this.guestLocked) return;
      obj[key] = input.checked;
      if (onChange) onChange(input.checked);
      if (isShared) this._notifySettingChange();
    });

    wrap.append(text, input, sw);
    this.bodyEl.appendChild(wrap);
  }

  _segmented(label, obj, key, options, onChange = null, isShared = false) {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl-segmented' + (isShared && this.guestLocked ? ' guest-locked' : '');

    const lbl = document.createElement('span');
    lbl.className = 'ctrl-label';
    lbl.style.fontSize = '11.5px';
    lbl.textContent = label;

    const group = document.createElement('div');
    group.className = 'seg-group';
    group.style.gridTemplateColumns = `repeat(${options.length}, 1fr)`;

    const btns = [];
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn' + (obj[key] === opt.value ? ' active' : '');
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (isShared && this.guestLocked) return;
        obj[key] = opt.value;
        btns.forEach((b, idx) => b.classList.toggle('active', options[idx].value === opt.value));
        if (onChange) onChange(opt.value);
        if (isShared) this._notifySettingChange();
      });
      btns.push(btn);
      group.appendChild(btn);
    }

    wrap.append(lbl, group);
    this.bodyEl.appendChild(wrap);
  }

  _select(label, obj, key, options, onChange = null, onPreview = null) {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl-select';

    const lbl = document.createElement('span');
    lbl.className = 'ctrl-label';
    lbl.style.fontSize = '11.5px';
    lbl.textContent = label;

    const row = document.createElement('div');
    row.className = 'select-row';

    const select = document.createElement('select');
    select.className = 'panel-select';
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (obj[key] === opt.value) o.selected = true;
      select.appendChild(o);
    }
    select.addEventListener('change', () => {
      obj[key] = select.value;
      if (onChange) onChange(select.value);
    });

    row.appendChild(select);

    if (onPreview) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preview-btn';
      btn.textContent = '▶';
      btn.title = 'Preview selected sound';
      btn.addEventListener('click', () => onPreview(select.value));
      row.appendChild(btn);
    }

    wrap.append(lbl, row);
    this.bodyEl.appendChild(wrap);
  }
}
