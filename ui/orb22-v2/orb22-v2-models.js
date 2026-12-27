/* 衡简全局悬浮球 · A 版精密青铜浑天仪第二轮精修模型与 4 档速度状态机（D21-ORB22-V2）
   严格保留 A 版造型，全面增强实心铸铜天球质感、厚壁轨道双 45° 倒角、外沿双沟槽、精工双阶梯方榫与空间遮挡 */
(function (global) {
  'use strict';

  var SPEED_PRESETS = {
    still: { id: 'still', label: '静止', mult: 0 },
    slow: { id: 'slow', label: '慢速', mult: 0.55 },
    standard: { id: 'standard', label: '标准', mult: 1.0 },
    fast: { id: 'fast', label: '快速', mult: 1.85 },
  };

  var SPEED_ORDER = ['still', 'slow', 'standard', 'fast'];

  var MODEL_META = {
    id: 'bronze-v2',
    code: 'A · 精修版',
    name: '精密青铜浑天仪',
    paletteNote: '深熟古铜包浆 + 乌青冷铸天球 + 错亮泥金十二辰 + 乌铜双阶方榫',
    subtitle: '加厚双 45° 倒角轨道 · 双阶梯极轴套 · 四档调速记忆 · 静止按需休眠',
    summary: '在第一版 A 款基础上精修实体质感与机械精度：铸铜天球增加微锻造肌理、赤道四向铆扣与双阶梯极轴套；黄道斜环加厚至 0.155、十二辰子午主环加厚至 0.195 并引入外沿双机械沟槽与深乌铜压暗内衬；四角升级为双阶梯精工方榫卡箍配圆顶黄铜铆钉，转至天球背后形成清晰厚重的物理遮挡。',
  };

  /* 厚壁 45° 大倒角金属轨道（grooveCount: 1 单槽 / 2 双机械沟槽） */
  function createThickTrackGeo(THREE, innerR, outerR, thickness, segments, grooveCount) {
    var seg = segments || 104;
    var hw = (outerR - innerR) * 0.5;
    var hh = thickness * 0.5;
    var b = Math.min(hw, hh) * 0.30; // 强化 45° 双倒角切面
    var groove = Math.min(hw * 0.15, 0.015);
    var pts = [
      new THREE.Vector2(innerR + b, -hh),
      new THREE.Vector2(outerR - b, -hh),
      new THREE.Vector2(outerR, -hh + b),
    ];
    if (grooveCount === 2) {
      // 外沿双机械沟槽：中央保留一条挺拔亮铜凸脊，两侧各切一道深槽
      pts.push(
        new THREE.Vector2(outerR, -hh * 0.50),
        new THREE.Vector2(outerR - groove, -hh * 0.42),
        new THREE.Vector2(outerR - groove, -hh * 0.16),
        new THREE.Vector2(outerR, -hh * 0.10),
        new THREE.Vector2(outerR, hh * 0.10),
        new THREE.Vector2(outerR - groove, hh * 0.16),
        new THREE.Vector2(outerR - groove, hh * 0.42),
        new THREE.Vector2(outerR, hh * 0.50)
      );
    } else {
      pts.push(
        new THREE.Vector2(outerR, -hh * 0.28),
        new THREE.Vector2(outerR - groove, -hh * 0.20),
        new THREE.Vector2(outerR - groove, hh * 0.20),
        new THREE.Vector2(outerR, hh * 0.28)
      );
    }
    pts.push(
      new THREE.Vector2(outerR, hh - b),
      new THREE.Vector2(outerR - b, hh),
      new THREE.Vector2(innerR + b, hh),
      new THREE.Vector2(innerR, hh - b),
      new THREE.Vector2(innerR, -hh + b),
      new THREE.Vector2(innerR + b, -hh)
    );
    var geo = new THREE.LatheGeometry(pts, seg);
    geo.rotateX(Math.PI / 2); // 环面位于 XY 平面
    geo.computeVertexNormals();
    return geo;
  }

  /* 极坐标无接缝环面刻盘 */
  function createPolarFaceGeo(THREE, innerR, outerR, segments) {
    var seg = segments || 104;
    var geo = new THREE.BufferGeometry();
    var pos = [], norm = [], uv = [], idx = [];
    for (var i = 0; i <= seg; i++) {
      var u = i / seg;
      var a = u * Math.PI * 2;
      var ca = Math.cos(a), sa = Math.sin(a);
      pos.push(ca * innerR, sa * innerR, 0);
      norm.push(0, 0, 1);
      uv.push(u, 0);
      pos.push(ca * outerR, sa * outerR, 0);
      norm.push(0, 0, 1);
      uv.push(u, 1);
    }
    for (var k = 0; k < seg; k++) {
      var m = k * 2;
      idx.push(m, m + 1, m + 3);
      idx.push(m, m + 3, m + 2);
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  }

  function buildBronzeV2(THREE, textures, quality, initialSpeed) {
    var isHigh = quality !== 'lite';
    var seg = isHigh ? 108 : 64;
    var root = new THREE.Group();

    // ===== 材质体系（避免 color 与深色 map 双重相乘发死黑） =====
    var giltMat = new THREE.MeshStandardMaterial({
      color: 0xe2c07a,
      roughnessMap: textures.brushedGilt,
      metalness: 0.90,
      roughness: 0.28,
    });
    var darkBronzeMat = new THREE.MeshStandardMaterial({
      color: 0x3b332a,
      roughnessMap: textures.brushedGilt,
      metalness: 0.80,
      roughness: 0.42,
    });
    var grooveDarkMat = new THREE.MeshStandardMaterial({
      color: 0x26201a,
      metalness: 0.72,
      roughness: 0.56,
    });
    var bronzeBodyMat = new THREE.MeshStandardMaterial({
      color: 0xb99b72,
      roughnessMap: textures.bronzeMeridian.roughnessMap,
      metalness: 0.78,
      roughness: 0.40,
    });
    var bronzeMerFaceMat = new THREE.MeshStandardMaterial({
      color: 0xf6ecd8,
      map: textures.bronzeMeridian.map,
      bumpMap: textures.bronzeMeridian.bumpMap,
      bumpScale: 0.032,
      roughnessMap: textures.bronzeMeridian.roughnessMap,
      metalness: 0.62,
      roughness: 0.40,
      side: THREE.DoubleSide,
    });
    var bronzeEcFaceMat = new THREE.MeshStandardMaterial({
      color: 0xf3e8d2,
      map: textures.bronzeEcliptic.map,
      bumpMap: textures.bronzeEcliptic.bumpMap,
      bumpScale: 0.028,
      roughnessMap: textures.bronzeEcliptic.roughnessMap,
      metalness: 0.66,
      roughness: 0.39,
      side: THREE.DoubleSide,
    });
    var globeMat = new THREE.MeshStandardMaterial({
      color: 0xe8ded0,
      map: textures.bronzeGlobe.map,
      bumpMap: textures.bronzeGlobe.bumpMap,
      bumpScale: 0.026,
      roughnessMap: textures.bronzeGlobe.roughnessMap,
      metalness: 0.72,
      roughness: 0.44,
    });

    // ===== 1. 实心乌青铸铜天球核心（r=0.55，最远包络 <= 0.625，严格小于内环 0.685） =====
    var core = new THREE.Group();
    var globe = new THREE.Mesh(
      new THREE.SphereGeometry(0.55, isHigh ? 52 : 28, isHigh ? 38 : 22),
      globeMat
    );
    // 实体拉丝鎏金赤道双倒角腰带（0.535–0.596, th=0.076）
    var eqCollar = new THREE.Mesh(
      createThickTrackGeo(THREE, 0.535, 0.596, 0.076, 72, 1),
      giltMat
    );
    eqCollar.rotation.x = Math.PI / 2;

    // 沿赤道四向嵌 4 枚微凸乌铜金心方铆扣（转动辨识度极佳）
    var eqStudBaseGeo = new THREE.BoxGeometry(0.044, 0.052, 0.036);
    var eqStudPinGeo = new THREE.SphereGeometry(0.015, 10, 8);
    for (var s = 0; s < 4; s++) {
      var sa = (s * Math.PI) / 2;
      var stud = new THREE.Group();
      stud.add(new THREE.Mesh(eqStudBaseGeo, darkBronzeMat));
      var pin = new THREE.Mesh(eqStudPinGeo, giltMat);
      pin.position.z = 0.016;
      stud.add(pin);
      stud.position.set(Math.sin(sa) * 0.588, 0, Math.cos(sa) * 0.588);
      stud.rotation.y = sa;
      core.add(stud);
    }

    // 上下双极双阶梯实心轴套（宽铜座 + 鎏金紧固环 + 顶珠，最大 y = ±0.625）
    var seatBaseGeo = new THREE.CylinderGeometry(0.115, 0.155, 0.055, 24);
    var collarGeo = new THREE.CylinderGeometry(0.088, 0.094, 0.036, 24);
    var finialGeo = new THREE.SphereGeometry(0.046, 18, 14);
    [1, -1].forEach(function (dir) {
      var sb = new THREE.Mesh(seatBaseGeo, bronzeBodyMat);
      sb.position.y = dir * 0.532;
      if (dir < 0) sb.rotation.z = Math.PI;
      var cl = new THREE.Mesh(collarGeo, giltMat);
      cl.position.y = dir * 0.568;
      var fn = new THREE.Mesh(finialGeo, giltMat);
      fn.position.y = dir * 0.588;
      core.add(sb, cl, fn);
    });
    core.add(globe, eqCollar);

    // ===== 2. 内层 23.4° 加厚黄道斜环（0.685–0.845, th=0.155, 最大包络半径 0.8485 < 0.895） =====
    var inner = new THREE.Group();
    var ecTh = 0.155;
    var ecRing = new THREE.Mesh(
      createThickTrackGeo(THREE, 0.685, 0.845, ecTh, seg, 1),
      bronzeBodyMat
    );
    var ecFaceGeo = createPolarFaceGeo(THREE, 0.696, 0.834, seg);
    var ecF = new THREE.Mesh(ecFaceGeo, bronzeEcFaceMat);
    ecF.position.z = ecTh / 2 + 0.0025;
    var ecB = new THREE.Mesh(ecFaceGeo, bronzeEcFaceMat);
    ecB.position.z = -(ecTh / 2 + 0.0025);
    ecB.rotation.y = Math.PI;

    // 外沿深乌铜内嵌槽圈（强化 64px 轮廓对比）
    var ecGrooveRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.839, 0.011, 10, seg),
      grooveDarkMat
    );
    // 正反内外缘拉丝金收口边线
    var ecRimGeo = new THREE.TorusGeometry(0.834, 0.007, 8, seg);
    var ecRimF = new THREE.Mesh(ecRimGeo, giltMat);
    ecRimF.position.z = ecTh / 2 + 0.003;
    var ecRimB = ecRimF.clone();
    ecRimB.position.z = -(ecTh / 2 + 0.003);
    inner.add(ecRing, ecF, ecB, ecGrooveRing, ecRimF, ecRimB);

    // 12 枚贴合型拉丝金方铆钉（严控不超外径 0.850）
    var ecStudGeo = new THREE.BoxGeometry(0.036, 0.036, ecTh + 0.018);
    for (var i = 0; i < 12; i++) {
      var ia = (i / 12) * Math.PI * 2;
      var es = new THREE.Mesh(ecStudGeo, giltMat);
      es.position.set(Math.cos(ia) * 0.765, Math.sin(ia) * 0.765, 0);
      es.rotation.z = ia;
      inner.add(es);
    }

    // ===== 3. 外层加厚十二辰子午主环（0.895–1.135, th=0.195, 双机械沟槽 + 双阶梯精工方榫） =====
    var outer = new THREE.Group();
    var merTh = 0.195;
    var merRing = new THREE.Mesh(
      createThickTrackGeo(THREE, 0.895, 1.135, merTh, seg, 2),
      bronzeBodyMat
    );
    var merFaceGeo = createPolarFaceGeo(THREE, 0.908, 1.122, seg);
    var merF = new THREE.Mesh(merFaceGeo, bronzeMerFaceMat);
    merF.position.z = merTh / 2 + 0.003;
    var merB = new THREE.Mesh(merFaceGeo, bronzeMerFaceMat);
    merB.position.z = -(merTh / 2 + 0.003);
    merB.rotation.y = Math.PI;

    // 外沿双机械槽内深乌铜压暗环
    var merGrooveA = new THREE.Mesh(new THREE.TorusGeometry(1.123, 0.012, 10, seg), grooveDarkMat);
    merGrooveA.position.z = merTh * 0.145;
    var merGrooveB = merGrooveA.clone();
    merGrooveB.position.z = -merTh * 0.145;

    // 正反内外缘纤细拉丝金收口边线（64px 下轮廓犀利）
    var rimOuterGeo = new THREE.TorusGeometry(1.122, 0.009, 8, seg);
    var rimInnerGeo = new THREE.TorusGeometry(0.908, 0.008, 8, seg);
    [1, -1].forEach(function (dir) {
      var ro = new THREE.Mesh(rimOuterGeo, giltMat);
      ro.position.z = dir * (merTh / 2 + 0.004);
      var ri = new THREE.Mesh(rimInnerGeo, giltMat);
      ri.position.z = dir * (merTh / 2 + 0.004);
      outer.add(ro, ri);
    });
    outer.add(merRing, merF, merB, merGrooveA, merGrooveB);

    // 4 枚精工双阶梯方榫卡箍（外层深乌铜主卡块 + 中段拉丝金套箍 + 正反双头圆顶黄铜铆钉）
    var claspOuterGeo = new THREE.BoxGeometry(0.118, 0.278, merTh + 0.056);
    var claspStepGeo = new THREE.BoxGeometry(0.132, 0.228, merTh + 0.022);
    var claspBandGeo = new THREE.BoxGeometry(0.054, 0.290, merTh + 0.068);
    var rivetShaftGeo = new THREE.CylinderGeometry(0.020, 0.020, merTh + 0.074, 14);
    rivetShaftGeo.rotateX(Math.PI / 2);
    var rivetDomeGeo = new THREE.SphereGeometry(0.024, 14, 10);
    for (var k = 0; k < 4; k++) {
      var ang = (k * Math.PI) / 2;
      var jt = new THREE.Group();
      jt.add(
        new THREE.Mesh(claspOuterGeo, darkBronzeMat),
        new THREE.Mesh(claspStepGeo, bronzeBodyMat),
        new THREE.Mesh(claspBandGeo, giltMat),
        new THREE.Mesh(rivetShaftGeo, giltMat)
      );
      var dF = new THREE.Mesh(rivetDomeGeo, giltMat);
      dF.scale.set(1, 1, 0.55);
      dF.position.z = merTh * 0.5 + 0.036;
      var dB = dF.clone();
      dB.position.z = -(merTh * 0.5 + 0.036);
      jt.add(dF, dB);
      jt.position.set(Math.cos(ang) * 1.015, Math.sin(ang) * 1.015, 0);
      jt.rotation.z = ang + Math.PI / 2;
      outer.add(jt);
    }

    root.add(outer, inner, core);

    var baseOuter = [0.16, 0.30, 0.06];
    var baseInner = [0.42, 0.34, 0.18];
    outer.rotation.set(baseOuter[0], baseOuter[1], baseOuter[2]);
    inner.rotation.set(baseInner[0], baseInner[1], baseInner[2]);

    // 4 档速度状态机（默认 standard 较 v1 提速约 45%）
    var speedId = SPEED_PRESETS[initialSpeed] ? initialSpeed : 'standard';
    var state = 'idle'; // idle | hover | active
    var totalTime = 0;
    var hoverLerp = 0;
    var activeLerp = 0;
    var clickImpulse = 0;
    var ptrX = 0, ptrY = 0;
    var lastOuterX = baseOuter[0];
    var lastCoreX = 0;
    var lastRootY = 0;
    var lastScale = 1;

    function setSpeed(nextId) {
      if (SPEED_PRESETS[nextId]) speedId = nextId;
    }
    function setState(next) {
      if (next === 'click') {
        clickImpulse = 1.0;
        return;
      }
      state = next;
    }
    function setPointer(nx, ny) {
      ptrX = Math.max(-1, Math.min(1, nx || 0));
      ptrY = Math.max(-1, Math.min(1, ny || 0));
    }

    function update(dt) {
      var d = Math.min(0.05, Math.max(0.001, dt || 0.016));
      var mult = SPEED_PRESETS[speedId].mult;
      var isStill = mult === 0;

      var tHover = state === 'hover' ? 1 : 0;
      var tActive = state === 'active' ? 1 : 0;
      hoverLerp += (tHover - hoverLerp) * Math.min(1, d * 7);
      activeLerp += (tActive - activeLerp) * Math.min(1, d * 6);
      if (Math.abs(tHover - hoverLerp) < 0.0002) hoverLerp = tHover;
      if (Math.abs(tActive - activeLerp) < 0.0002) activeLerp = tActive;
      if (clickImpulse > 0) clickImpulse = Math.max(0, clickImpulse - d * 2.8);

      // 沉稳机械阻尼轻弹
      var bounce = clickImpulse > 0 ? Math.sin(clickImpulse * Math.PI * 1.5) * clickImpulse * 0.072 : 0;
      lastScale = 1 + hoverLerp * 0.05 + activeLerp * 0.03 + bounce;
      root.scale.setScalar(lastScale);

      if (isStill) {
        // 静止档：停止自转与上下呼吸漂浮，仅保留悬停/点击微倾与轻弹；微差直接吸附收敛以进入休眠
        lastRootY = hoverLerp * 0.025;
        root.position.y = lastRootY;
        var targetOuterX = baseOuter[0] + ptrY * 0.14;
        var targetCoreX = ptrY * 0.10;
        outer.rotation.x += (targetOuterX - outer.rotation.x) * Math.min(1, d * 10);
        core.rotation.x += (targetCoreX - core.rotation.x) * Math.min(1, d * 10);
        if (Math.abs(targetOuterX - outer.rotation.x) < 0.001) outer.rotation.x = targetOuterX;
        if (Math.abs(targetCoreX - core.rotation.x) < 0.001) core.rotation.x = targetCoreX;
        lastOuterX = outer.rotation.x;
        lastCoreX = core.rotation.x;
        return;
      }

      totalTime += d * mult;
      lastRootY = Math.sin(totalTime * 1.35) * 0.026 + hoverLerp * 0.032;
      root.position.y = lastRootY;

      // standard 档基础速度较 v1 提速约 45%：外环 0.32、内环 0.44/-0.26、核心 0.18
      var spd = mult * (1 + hoverLerp * 0.48 - activeLerp * 0.36) + clickImpulse * 1.25;
      outer.rotation.y += d * 0.32 * spd;
      outer.rotation.x = baseOuter[0] + ptrY * 0.16 + Math.sin(totalTime * 0.55) * 0.055;
      inner.rotation.x += d * 0.44 * spd;
      inner.rotation.y -= d * 0.26 * spd;
      core.rotation.y += d * 0.18 * spd + ptrX * 0.004;
      core.rotation.x = Math.sin(totalTime * 0.72) * 0.05 + ptrY * 0.12;
      lastOuterX = outer.rotation.x;
      lastCoreX = core.rotation.x;
    }

    function isSleeping() {
      if (SPEED_PRESETS[speedId].mult !== 0) return false;
      var tHover = state === 'hover' ? 1 : 0;
      var tActive = state === 'active' ? 1 : 0;
      var targetOuterX = baseOuter[0] + ptrY * 0.14;
      var targetCoreX = ptrY * 0.10;
      return (
        Math.abs(tHover - hoverLerp) < 0.0005 &&
        Math.abs(tActive - activeLerp) < 0.0005 &&
        clickImpulse <= 0.0005 &&
        Math.abs(ptrX) < 0.0005 &&
        Math.abs(ptrY) < 0.0005 &&
        Math.abs(targetOuterX - lastOuterX) < 0.0005 &&
        Math.abs(targetCoreX - lastCoreX) < 0.0005
      );
    }

    function getAngles() {
      return {
        outerX: Number(outer.rotation.x.toFixed(5)),
        outerY: Number(outer.rotation.y.toFixed(5)),
        innerX: Number(inner.rotation.x.toFixed(5)),
        innerY: Number(inner.rotation.y.toFixed(5)),
        coreY: Number(core.rotation.y.toFixed(5)),
      };
    }

    function dispose() {
      root.traverse(function (obj) {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach(function (m) { m.dispose(); });
          else obj.material.dispose();
        }
      });
    }

    return {
      id: 'bronze-v2',
      root: root,
      setSpeed: setSpeed,
      getSpeed: function () { return speedId; },
      setState: setState,
      setPointer: setPointer,
      update: update,
      isSleeping: isSleeping,
      getAngles: getAngles,
      dispose: dispose,
    };
  }

  global.ORB22_V2_MODELS = {
    MODEL_META: MODEL_META,
    SPEED_PRESETS: SPEED_PRESETS,
    SPEED_ORDER: SPEED_ORDER,
    buildBronzeV2: buildBronzeV2,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
