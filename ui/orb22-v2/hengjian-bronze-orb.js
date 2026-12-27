/* 衡简 · 精密青铜浑天仪全局常驻悬浮球独立组件（D21-ORB22-V2）
   暴露 window.HengjianBronzeOrb.mount(options) 与 window.HengjianBronzeOrb.createEngine(...)
   特性：localStorage 跨页记忆 / 多标签同步 / 7px 防误触拖动吸附 / 面板避让 / 四态反馈与点亮闭环 / 静止休眠 */
(function (global) {
  'use strict';

  var DEFAULT_STORAGE_KEY = 'hengjian.bronzeOrb.prefs.v2';
  var DRAG_THRESHOLD = 7;

  var DEFAULT_SHORTCUTS = [
    {
      id: 'lens',
      label: '阅读透镜',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><circle cx="11" cy="11" r="2.6"/><path d="M16 16l4.2 4.2"/></svg>',
    },
    {
      id: 'bookmark',
      label: '古风书签',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 4h11v16l-5.5-3.8L6.5 20V4z"/><path d="M9.5 8.5h5"/></svg>',
    },
    {
      id: 'excerpt',
      label: '摘录收藏',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 6.5h13v11h-13z"/><path d="M8.5 10.5h7M8.5 13.8h4.5"/><path d="M16.5 6.5V4h-11"/></svg>',
    },
    {
      id: 'ask',
      label: '智能问答',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6.5h14v9.5H10l-4 3v-3H5V6.5z"/><path d="M9.5 11.2h5M12 8.7v5"/></svg>',
    },
  ];

  function hasWebGL() {
    try {
      var c = document.createElement('canvas');
      return !!(global.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (_) {
      return false;
    }
  }

  function safeReadPrefs(key) {
    try {
      var raw = global.localStorage && global.localStorage.getItem(key);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function safeWritePrefs(key, prefs) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, JSON.stringify(prefs));
      }
    } catch (_) {
      // 私密浏览或配额限制时静默降级
    }
  }

  function normalizeSpeed(id) {
    var models = global.ORB22_V2_MODELS;
    if (models && models.SPEED_PRESETS && models.SPEED_PRESETS[id]) return id;
    if (id === 'still' || id === 'slow' || id === 'standard' || id === 'fast') return id;
    return 'standard';
  }

  function createEngine(initialCanvas, options) {
    var opts = options || {};
    var TEX = global.ORB22_V2_TEXTURES;
    var MODELS = global.ORB22_V2_MODELS;
    var F2D = global.ORB22_V2_FALLBACK2D;

    var canvas = initialCanvas;
    var quality = opts.quality || (hasWebGL() ? 'high' : 'fallback2d');
    var speedId = normalizeSpeed(opts.speed || 'standard');
    var baseZ = opts.camZ || 3.68;
    var renderer = null, scene = null, camera = null, envTex = null, textures = null, modelObj = null, f2d = null;
    var canvasKind = 'none';
    var mode = 'fallback-2d';
    var state = 'idle';
    var rx = 0.08, ry = 0, zoom = 1;
    var dirty = true;

    function disposeTextures() {
      if (!textures) return;
      Object.keys(textures).forEach(function (k) {
        var t = textures[k];
        if (!t) return;
        if (typeof t.dispose === 'function') {
          t.dispose();
        } else {
          Object.keys(t).forEach(function (sub) {
            if (t[sub] && typeof t[sub].dispose === 'function') t[sub].dispose();
          });
        }
      });
      textures = null;
    }

    function disposeWebGL() {
      if (modelObj) { modelObj.dispose(); modelObj = null; }
      if (envTex) { envTex.dispose(); envTex = null; }
      disposeTextures();
      if (renderer) { renderer.dispose(); renderer = null; }
      scene = null;
      camera = null;
    }

    function swapCanvas(kind) {
      if (canvasKind === 'none' || canvasKind === kind) {
        canvasKind = kind;
        return;
      }
      var next = document.createElement('canvas');
      next.id = canvas.id;
      next.className = canvas.className;
      next.width = canvas.width;
      next.height = canvas.height;
      if (canvas.parentNode) canvas.parentNode.replaceChild(next, canvas);
      canvas = next;
      canvasKind = kind;
    }

    function initWebGL(isHigh) {
      var THREE = global.THREE;
      if (!THREE || !TEX || !MODELS) return false;
      try {
        renderer = new THREE.WebGLRenderer({
          canvas: canvas,
          antialias: true,
          alpha: true,
          powerPreference: isHigh ? 'high-performance' : 'low-power',
        });
        renderer.setClearColor(0x000000, 0);
        renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, isHigh ? 2 : 1));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.12;

        scene = new THREE.Scene();
        scene.background = null;
        camera = new THREE.PerspectiveCamera(36, 1, 0.1, 40);
        camera.position.set(0, 0.08, baseZ);

        envTex = TEX.createMuseumEnv(THREE, renderer);
        scene.environment = envTex;

        // 沉稳博物院三点光（强化厚金属双倒角与冷铸天球体量反差）
        var keyLight = new THREE.DirectionalLight(0xfff4e0, 2.25);
        keyLight.position.set(4.8, 5.4, 5.0);
        var rimLight = new THREE.DirectionalLight(0xb2d4d8, 1.55);
        rimLight.position.set(-4.8, 2.5, -3.6);
        var fillLight = new THREE.DirectionalLight(0xe6dac2, 0.72);
        fillLight.position.set(-2.6, -2.8, 2.8);
        var ambLight = new THREE.AmbientLight(0xffffff, 0.36);
        scene.add(keyLight, rimLight, fillLight, ambLight);

        textures = {
          bronzeMeridian: TEX.makeBronzeTrackTexture(THREE, 'meridian'),
          bronzeEcliptic: TEX.makeBronzeTrackTexture(THREE, 'ecliptic'),
          bronzeGlobe: TEX.makeCelestialGlobeTexture(THREE),
          brushedGilt: TEX.makeBrushedGiltTexture(THREE),
        };
        modelObj = MODELS.buildBronzeV2(THREE, textures, isHigh ? 'high' : 'lite', speedId);
        modelObj.setState(state);
        scene.add(modelObj.root);
        mode = isHigh ? 'webgl-high' : 'webgl-lite';
        dirty = true;
        return true;
      } catch (_) {
        disposeWebGL();
        return false;
      }
    }

    function setQuality(q) {
      quality = q;
      disposeWebGL();
      f2d = null;
      if (q === 'fallback2d') {
        swapCanvas('2d');
        f2d = F2D.createFallback2D(canvas, speedId);
        f2d.setState(state);
        mode = 'fallback-2d';
        dirty = true;
        return mode;
      }
      swapCanvas('webgl');
      if (!initWebGL(q === 'high')) {
        swapCanvas('2d');
        f2d = F2D.createFallback2D(canvas, speedId);
        f2d.setState(state);
        mode = 'fallback-2d';
      }
      dirty = true;
      return mode;
    }

    function setSpeed(nextSpeed) {
      speedId = normalizeSpeed(nextSpeed);
      if (modelObj) modelObj.setSpeed(speedId);
      if (f2d) f2d.setSpeed(speedId);
      dirty = true;
    }

    function setState(st) {
      if (st !== 'click') state = st;
      if (modelObj) modelObj.setState(st);
      if (f2d) f2d.setState(st);
      dirty = true;
    }

    function setPointer(nx, ny) {
      if (modelObj) modelObj.setPointer(nx, ny);
      dirty = true;
    }

    function setOrbit(nextRx, nextRy, nextZoom) {
      rx = Math.max(-1.15, Math.min(1.15, nextRx));
      ry = nextRy;
      zoom = Math.max(0.75, Math.min(1.48, nextZoom));
      dirty = true;
    }

    function isSleeping() {
      if (dirty) return false;
      if (f2d) return f2d.isSleeping();
      if (modelObj) return modelObj.isSleeping();
      return true;
    }

    function render(dt, force) {
      if (!force && isSleeping()) return false;
      dirty = false;
      if (f2d) {
        f2d.render(dt);
        return true;
      }
      if (!renderer || !scene || !camera || !modelObj) return false;
      var w = canvas.clientWidth || 64;
      var h = canvas.clientHeight || 64;
      var cur = renderer.getSize(new global.THREE.Vector2());
      if (Math.round(cur.x) !== Math.round(w) || Math.round(cur.y) !== Math.round(h)) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
      camera.position.z = baseZ / zoom;
      modelObj.root.rotation.x = rx;
      modelObj.root.rotation.y = ry;
      modelObj.update(dt);
      renderer.render(scene, camera);
      return true;
    }

    function getAngles() {
      if (modelObj) return modelObj.getAngles();
      if (f2d) return f2d.getAngles();
      return null;
    }

    function getCanvas() { return canvas; }

    function dispose() {
      disposeWebGL();
      if (f2d && typeof f2d.dispose === 'function') f2d.dispose();
      f2d = null;
    }

    setQuality(quality);

    return {
      getMode: function () { return mode; },
      getSpeed: function () { return speedId; },
      getOrbit: function () { return { rx: rx, ry: ry, zoom: zoom }; },
      getAngles: getAngles,
      getCanvas: getCanvas,
      isSleeping: isSleeping,
      wake: function () { dirty = true; },
      setQuality: setQuality,
      setSpeed: setSpeed,
      setState: setState,
      setPointer: setPointer,
      setOrbit: setOrbit,
      render: render,
      dispose: dispose,
    };
  }

  function mount(options) {
    var opts = options || {};
    var container = opts.container || document.body;
    var storageKey = opts.storageKey || DEFAULT_STORAGE_KEY;
    var shortcuts = Array.isArray(opts.shortcuts) && opts.shortcuts.length ? opts.shortcuts : DEFAULT_SHORTCUTS;
    var margin = typeof opts.margin === 'number' ? opts.margin : 20;
    var topMin = typeof opts.topMin === 'number' ? opts.topMin : 66;
    var bottomMin = typeof opts.bottomMin === 'number' ? opts.bottomMin : 76;

    var saved = safeReadPrefs(storageKey);
    var speed = normalizeSpeed(opts.speed || saved.speed || 'standard');
    var side = (opts.side || saved.side) === 'left' ? 'left' : 'right';
    var size = [56, 64, 76].indexOf(Number(opts.size || saved.size)) >= 0 ? Number(opts.size || saved.size) : 64;
    var quality = opts.quality || saved.quality || (hasWebGL() ? 'high' : 'fallback2d');
    if (quality !== 'high' && quality !== 'lite' && quality !== 'fallback2d') {
      quality = hasWebGL() ? 'high' : 'fallback2d';
    }
    var topRatio = typeof saved.topRatio === 'number' && saved.topRatio >= 0 && saved.topRatio <= 1
      ? saved.topRatio
      : null;

    var vhInit = global.innerHeight || 800;
    var orbTop = topRatio !== null
      ? Math.round(topMin + topRatio * Math.max(100, vhInit - topMin - size - bottomMin))
      : Math.max(topMin, vhInit - 160);
    var orbLeft = 0;
    var rightAvoidance = 0;
    var leftAvoidance = 0;
    var menuOpen = false;
    var activeActions = Object.create(null);
    var destroyed = false;
    var rafId = 0;
    var sleepTimerFrames = 0;

    function persistPrefs() {
      var vh = global.innerHeight || 800;
      var avail = Math.max(1, vh - topMin - size - bottomMin);
      topRatio = Math.max(0, Math.min(1, (orbTop - topMin) / avail));
      safeWritePrefs(storageKey, {
        speed: speed,
        side: side,
        topRatio: Number(topRatio.toFixed(4)),
        size: size,
        quality: quality,
      });
    }

    // 构建组件 DOM（完全自包含，方便多页面统一挂载）
    var orbAnchor = document.createElement('button');
    orbAnchor.type = 'button';
    orbAnchor.className = 'orb-anchor';
    orbAnchor.setAttribute('aria-label', '衡简全局科研助手 · 精密青铜浑天仪');
    orbAnchor.setAttribute('aria-expanded', 'false');

    var orbCanvas = document.createElement('canvas');
    orbCanvas.className = 'orb-canvas';
    orbCanvas.width = 128;
    orbCanvas.height = 128;
    orbAnchor.appendChild(orbCanvas);

    var radialLayer = document.createElement('div');
    radialLayer.className = 'radial-layer';
    radialLayer.setAttribute('aria-label', '全局科研助手快捷入口');

    container.appendChild(orbAnchor);
    container.appendChild(radialLayer);

    var engine = createEngine(orbCanvas, { quality: quality, speed: speed, camZ: 3.72 });

    var radialBtns = shortcuts.map(function (sc) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'radial-item';
      btn.dataset.action = sc.id;
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML =
        '<span class="radial-ico">' + sc.svg + '</span>' +
        '<span class="radial-lbl">' + sc.label + '</span>' +
        '<span class="radial-dot" aria-hidden="true"></span>';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (typeof opts.onAction === 'function') {
          opts.onAction(sc.id, Boolean(activeActions[sc.id]));
        }
      });
      radialLayer.appendChild(btn);
      return btn;
    });

    function computeSnapLeft(targetSide) {
      var vw = global.innerWidth || 1280;
      if (targetSide === 'left') {
        return Math.min(vw - size - margin, Math.max(margin, leftAvoidance + margin));
      }
      return Math.max(leftAvoidance + margin, vw - rightAvoidance - size - margin);
    }

    function positionOrb(leftPx, topPx) {
      var vw = global.innerWidth || 1280;
      var vh = global.innerHeight || 800;
      orbTop = Math.max(topMin, Math.min(vh - size - bottomMin, Math.round(topPx != null ? topPx : orbTop)));
      var maxLeft = Math.max(leftAvoidance + margin, vw - rightAvoidance - size - margin);
      var lx = typeof leftPx === 'number'
        ? Math.max(leftAvoidance + margin, Math.min(maxLeft, Math.round(leftPx)))
        : computeSnapLeft(side);
      orbLeft = lx;
      orbAnchor.style.width = size + 'px';
      orbAnchor.style.height = size + 'px';
      orbAnchor.style.left = lx + 'px';
      orbAnchor.style.top = orbTop + 'px';
      if (menuOpen) layoutRadial(lx + size / 2, orbTop + size / 2);
    }

    function layoutRadial(targetCx, targetCy) {
      var vw = global.innerWidth || 1280;
      var vh = global.innerHeight || 800;
      // 严禁读取过渡期间 getBoundingClientRect，始终使用目标中心坐标计算，零滞后
      var cx = typeof targetCx === 'number' ? targetCx : orbLeft + size / 2;
      var cy = typeof targetCy === 'number' ? targetCy : orbTop + size / 2;
      var dirX = side === 'left' ? 1 : -1;
      var preferDown = cy < vh * 0.36;

      var offsets = preferDown
        ? [
            { dx: 108, dy: -4 },
            { dx: 104, dy: 48 },
            { dx: 82, dy: 100 },
            { dx: 42, dy: 146 },
          ]
        : [
            { dx: 104, dy: -162 },
            { dx: 118, dy: -108 },
            { dx: 118, dy: -54 },
            { dx: 96, dy: 0 },
          ];

      var minTx = leftAvoidance + 72;
      var maxTx = vw - rightAvoidance - 72;
      var count = radialBtns.length;

      radialBtns.forEach(function (btn, idx) {
        var o = offsets[idx] || { dx: 100, dy: -idx * 52 };
        var tx = cx + dirX * o.dx;
        var ty = cy + o.dy;
        tx = Math.max(minTx, Math.min(Math.max(minTx, maxTx), tx));
        ty = Math.max(topMin + 12, Math.min(vh - bottomMin - 10, ty));
        btn.classList.toggle('side-left', side === 'left');
        // 展开正序错落、收起逆序干脆回收入球心
        btn.style.transitionDelay = menuOpen ? (idx * 34) + 'ms' : ((count - 1 - idx) * 22) + 'ms';
        btn.style.left = Math.round(tx) + 'px';
        btn.style.top = Math.round(ty) + 'px';
        btn.classList.toggle('open', menuOpen);
        btn.setAttribute('tabindex', menuOpen ? '0' : '-1');
      });
    }

    function setMenuOpen(next) {
      menuOpen = Boolean(next);
      engine.setState(menuOpen ? 'active' : 'idle');
      orbAnchor.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
      layoutRadial();
      wakeLoop();
      if (typeof opts.onMenuChange === 'function') opts.onMenuChange(menuOpen);
    }

    function setActiveAction(actionId, isActive) {
      var flag = Boolean(isActive);
      activeActions[actionId] = flag;
      radialBtns.forEach(function (btn) {
        if (btn.dataset.action === actionId) {
          btn.classList.toggle('is-active', flag);
          btn.setAttribute('aria-pressed', flag ? 'true' : 'false');
        }
      });
    }

    function getActiveActions() {
      var list = [];
      Object.keys(activeActions).forEach(function (k) {
        if (activeActions[k]) list.push(k);
      });
      return list;
    }

    function setSpeed(nextSpeed, skipPersist) {
      speed = normalizeSpeed(nextSpeed);
      engine.setSpeed(speed);
      wakeLoop();
      if (!skipPersist) persistPrefs();
      if (typeof opts.onSpeedChange === 'function') opts.onSpeedChange(speed);
    }

    function setSize(px, skipPersist) {
      var valid = [56, 64, 76].indexOf(Number(px)) >= 0 ? Number(px) : 64;
      size = valid;
      positionOrb(undefined, orbTop);
      wakeLoop();
      if (!skipPersist) persistPrefs();
      if (typeof opts.onSizeChange === 'function') opts.onSizeChange(size);
    }

    function setQuality(nextQ, skipPersist) {
      quality = nextQ;
      engine.setQuality(nextQ);
      wakeLoop();
      if (!skipPersist) persistPrefs();
      if (typeof opts.onQualityChange === 'function') opts.onQualityChange(engine.getMode());
    }

    function setRightAvoidance(px) {
      rightAvoidance = Math.max(0, Number(px) || 0);
      positionOrb(undefined, orbTop);
    }

    function setLeftAvoidance(px) {
      leftAvoidance = Math.max(0, Number(px) || 0);
      positionOrb(undefined, orbTop);
    }

    function snapTo(nextSide, topPx) {
      side = nextSide === 'left' ? 'left' : 'right';
      positionOrb(undefined, topPx);
      persistPrefs();
      if (typeof opts.onSnap === 'function') opts.onSnap(side);
    }

    // 渲染循环（支持后台标签页跳过与静止稳态自动休眠）
    var lastTs = performance.now();
    var renderCount = 0;

    function wakeLoop() {
      engine.wake();
      sleepTimerFrames = 0;
      if (!rafId && !destroyed) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    }

    function tick(now) {
      rafId = 0;
      if (destroyed) return;
      var dt = (now - lastTs) / 1000;
      lastTs = now;
      if (document.hidden) {
        // 页面在后台时暂停提交 GPU 帧，切回前台自动恢复
        return;
      }
      var rendered = engine.render(dt, false);
      if (rendered) renderCount++;
      if (engine.isSleeping()) {
        sleepTimerFrames++;
        if (sleepTimerFrames > 4) {
          // 静止档稳态已彻底收敛，停止 rAF 空转以节省电量和 GPU
          return;
        }
      } else {
        sleepTimerFrames = 0;
      }
      rafId = requestAnimationFrame(tick);
    }

    // 拖动 vs 点击双重防误触判定（阈值 7px + pointerCapture + pointercancel 安全清理）
    var drag = null;
    function resetDrag() {
      if (!drag) return;
      drag = null;
      orbAnchor.classList.remove('dragging');
    }

    function onPointerDown(e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      var rect = orbAnchor.getBoundingClientRect();
      drag = {
        pointerId: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        lx: rect.left,
        ly: rect.top,
        moved: false,
      };
      try { orbAnchor.setPointerCapture(e.pointerId); } catch (_) {}
      wakeLoop();
    }

    function onPointerMove(e) {
      var r = orbAnchor.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        engine.setPointer(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1);
        wakeLoop();
      }
      if (!drag || e.pointerId !== drag.pointerId) return;
      var dx = e.clientX - drag.sx;
      var dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        drag.moved = true;
        orbAnchor.classList.add('dragging');
        if (menuOpen) setMenuOpen(false);
      }
      if (drag.moved) {
        positionOrb(drag.lx + dx, drag.ly + dy);
      }
    }

    function onPointerUp(e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      var wasMoved = drag.moved;
      try { orbAnchor.releasePointerCapture(e.pointerId); } catch (_) {}
      resetDrag();
      engine.setState('click');
      wakeLoop();

      if (!wasMoved) {
        // 单击始终正常展开/收起四入口（即便阅读透镜等面板处于打开状态）
        setMenuOpen(!menuOpen);
        return;
      }

      var rect = orbAnchor.getBoundingClientRect();
      var vw = global.innerWidth || 1280;
      var usableMid = leftAvoidance + (vw - leftAvoidance - rightAvoidance) / 2;
      side = rect.left + size / 2 < usableMid ? 'left' : 'right';
      positionOrb(undefined, rect.top);
      persistPrefs();
      if (typeof opts.onSnap === 'function') opts.onSnap(side);
    }

    function onPointerCancel() {
      resetDrag();
      engine.setState(menuOpen ? 'active' : 'idle');
      wakeLoop();
    }

    function onPointerEnter() {
      if (!menuOpen) engine.setState('hover');
      wakeLoop();
    }

    function onPointerLeave() {
      engine.setPointer(0, 0);
      if (!menuOpen) engine.setState('idle');
      wakeLoop();
    }

    function onResize() {
      positionOrb(undefined, orbTop);
      wakeLoop();
    }

    function onVisibilityChange() {
      if (!document.hidden) wakeLoop();
    }

    // 跨标签页偏好同步（未来多页面常驻协同）
    function onStorage(e) {
      if (e.key !== storageKey || !e.newValue) return;
      try {
        var next = JSON.parse(e.newValue);
        if (next.speed && next.speed !== speed) setSpeed(next.speed, true);
        if (next.size && Number(next.size) !== size) setSize(next.size, true);
        if (next.side && next.side !== side) {
          side = next.side === 'left' ? 'left' : 'right';
          positionOrb(undefined, orbTop);
        }
      } catch (_) {}
    }

    orbAnchor.addEventListener('pointerdown', onPointerDown);
    orbAnchor.addEventListener('pointermove', onPointerMove);
    orbAnchor.addEventListener('pointerup', onPointerUp);
    orbAnchor.addEventListener('pointercancel', onPointerCancel);
    orbAnchor.addEventListener('lostpointercapture', onPointerCancel);
    orbAnchor.addEventListener('pointerenter', onPointerEnter);
    orbAnchor.addEventListener('pointerleave', onPointerLeave);
    global.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibilityChange);
    global.addEventListener('storage', onStorage);

    // 初始落位与首帧绘制
    positionOrb(undefined, orbTop);
    engine.render(0.016, true);
    wakeLoop();

    function getState() {
      var orbRect = orbAnchor.getBoundingClientRect();
      var items = radialBtns.map(function (b) {
        var r = b.getBoundingClientRect();
        return {
          id: b.dataset.action,
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          left: Math.round(r.left),
          right: Math.round(r.right),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          open: b.classList.contains('open'),
          active: b.classList.contains('is-active'),
        };
      });
      return {
        speed: speed,
        side: side,
        size: size,
        quality: quality,
        renderMode: engine.getMode(),
        menuOpen: menuOpen,
        sleeping: engine.isSleeping(),
        renderCount: renderCount,
        rightAvoidance: rightAvoidance,
        leftAvoidance: leftAvoidance,
        activeActions: getActiveActions(),
        angles: engine.getAngles(),
        orbRect: {
          left: Math.round(orbRect.left),
          right: Math.round(orbRect.right),
          top: Math.round(orbRect.top),
          bottom: Math.round(orbRect.bottom),
        },
        orbCenterX: Math.round(orbRect.left + orbRect.width / 2),
        orbCenterY: Math.round(orbRect.top + orbRect.height / 2),
        radialItems: items,
      };
    }

    function destroy() {
      destroyed = true;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      orbAnchor.removeEventListener('pointerdown', onPointerDown);
      orbAnchor.removeEventListener('pointermove', onPointerMove);
      orbAnchor.removeEventListener('pointerup', onPointerUp);
      orbAnchor.removeEventListener('pointercancel', onPointerCancel);
      orbAnchor.removeEventListener('lostpointercapture', onPointerCancel);
      orbAnchor.removeEventListener('pointerenter', onPointerEnter);
      orbAnchor.removeEventListener('pointerleave', onPointerLeave);
      global.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      global.removeEventListener('storage', onStorage);
      engine.dispose();
      if (orbAnchor.parentNode) orbAnchor.parentNode.removeChild(orbAnchor);
      if (radialLayer.parentNode) radialLayer.parentNode.removeChild(radialLayer);
    }

    return {
      setSpeed: function (s) { setSpeed(s, false); },
      setSize: function (px) { setSize(px, false); },
      setQuality: function (q) { setQuality(q, false); },
      setMenuOpen: setMenuOpen,
      setActiveAction: setActiveAction,
      getActiveActions: getActiveActions,
      setRightAvoidance: setRightAvoidance,
      setLeftAvoidance: setLeftAvoidance,
      snapTo: snapTo,
      getState: getState,
      wake: wakeLoop,
      destroy: destroy,
    };
  }

  global.HengjianBronzeOrb = {
    STORAGE_KEY: DEFAULT_STORAGE_KEY,
    DEFAULT_SHORTCUTS: DEFAULT_SHORTCUTS,
    createEngine: createEngine,
    mount: mount,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
