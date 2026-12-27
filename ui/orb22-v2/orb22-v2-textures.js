/* 衡简全局悬浮球 · A 版精密青铜浑天仪第二轮精修纹理与博物院展柜光影（D21-ORB22-V2 · 零外部贴图） */
(function (global) {
  'use strict';

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d')];
  }

  function configureTex(THREE, canvas, isColor, wrapS, wrapT) {
    var tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = wrapS || THREE.RepeatWrapping;
    tex.wrapT = wrapT || THREE.RepeatWrapping;
    if (isColor && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  }

  function seeded(seed) {
    var s = seed || 1337;
    return function () {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
  }

  /* 博物院压沉展柜漫射影棚：拉开明暗光比，让 64px 小尺寸依然立体犀利 */
  function createMuseumEnv(THREE, renderer) {
    var pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();

    var envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x12161c);

    function addPanel(w, h, pos, color, intensity) {
      var mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(color).multiplyScalar(intensity),
          side: THREE.DoubleSide,
        })
      );
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.lookAt(0, 0, 0);
      envScene.add(mesh);
    }

    // 顶部暖象牙柔光箱（雕塑厚环顶部倒角与天球肩光）
    addPanel(16, 12, [0, 10, 3.2], 0xfff7ea, 2.65);
    // 右前宣纸暖主侧光（强化左右亮暗立体体量感）
    addPanel(10, 12, [9.5, 4.2, 6.4], 0xf7e6c9, 2.35);
    // 左后冷青轮廓灯（勾勒乌青铸铜与熟铜背边，拉开前后遮挡层次）
    addPanel(9, 12, [-9.2, 2.8, -5.2], 0xb8d7db, 1.85);
    // 右后锐利切面高光带（让厚壁双倒角边缘泛沉稳金属切面高光）
    addPanel(3.4, 11.5, [6.2, 1.8, -8.8], 0xfffaf2, 2.25);
    // 左侧弱补光（保留深暗部重量感，不糊成灰片）
    addPanel(8.5, 7.5, [-8.8, -0.5, 5.2], 0xd2dce6, 0.82);
    // 底部宣纸微反光（轻托厚环底面与天球下腹）
    addPanel(20, 20, [0, -8.6, 0], 0xcab99b, 1.20);

    var rt = pmrem.fromScene(envScene, 0.036);
    pmrem.dispose();
    return rt.texture;
  }

  /* 高解析深熟青铜厚环刻面贴图（2048×256 极坐标无接缝，提升 64px 辨识度） */
  function makeBronzeTrackTexture(THREE, mode) {
    var W = 2048, H = 256;
    var pairC = makeCanvas(W, H), c = pairC[0], ctx = pairC[1];
    var pairB = makeCanvas(W, H), b = pairB[0], bctx = pairB[1];
    var pairR = makeCanvas(W, H), r = pairR[0], rctx = pairR[1];

    // 略深沉的熟古铜底色，拉高泥金刻纹对比度
    ctx.fillStyle = '#5c4a34';
    ctx.fillRect(0, 0, W, H);
    bctx.fillStyle = '#929292';
    bctx.fillRect(0, 0, W, H);
    rctx.fillStyle = '#aeaeae';
    rctx.fillRect(0, 0, W, H);

    var rand = seeded(mode === 'meridian' ? 2203 : 3307);

    // 多层微锻造包浆、古铜锈韵与锤揲痕迹
    for (var i = 0; i < 340; i++) {
      var x = rand() * W, y = rand() * H, rad = 10 + rand() * 40;
      var t = rand();
      var g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      if (t > 0.72) {
        // 含蓄博物院青铜绿锈过渡
        g.addColorStop(0, 'rgba(58, 92, 78, 0.28)');
        g.addColorStop(1, 'rgba(58, 92, 78, 0)');
      } else if (t > 0.36) {
        g.addColorStop(0, 'rgba(116, 92, 60, 0.18)');
        g.addColorStop(1, 'rgba(116, 92, 60, 0)');
      } else {
        g.addColorStop(0, 'rgba(28, 22, 16, 0.34)');
        g.addColorStop(1, 'rgba(28, 22, 16, 0)');
      }
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);

      var rv = Math.round(126 + rand() * 82);
      rctx.fillStyle = 'rgba(' + rv + ',' + rv + ',' + rv + ',0.30)';
      rctx.fillRect(x - rad * 0.5, y - rad * 0.22, rad, rad * 0.44);
    }

    // 细密横向铸造拉丝纹理（强化金属真实感）
    for (var sy = 0; sy < H; sy += 2) {
      var alpha = 0.03 + rand() * 0.05;
      ctx.fillStyle = rand() > 0.5 ? 'rgba(220,196,154,' + alpha + ')' : 'rgba(24,18,12,' + alpha + ')';
      ctx.fillRect(0, sy, W, 1);
      var bv = Math.round(132 + (rand() - 0.5) * 34);
      bctx.fillStyle = 'rgba(' + bv + ',' + bv + ',' + bv + ',0.38)';
      bctx.fillRect(0, sy, W, 1);
    }

    var gold = '#edd08e';
    var goldMid = '#d5b06d';
    var goldDim = '#b99352';

    // 上下双轨加粗亮泥金嵌线（6px 外轨 + 3px 内轨）
    [16, 36, H - 36, H - 16].forEach(function (yy, idx) {
      var isOuter = idx === 0 || idx === 3;
      var lw = isOuter ? 6 : 3;
      // 阴刻黑边底槽
      ctx.fillStyle = 'rgba(22, 16, 10, 0.72)';
      ctx.fillRect(0, yy - lw / 2 - 1.5, W, lw + 3);
      ctx.fillStyle = isOuter ? gold : goldMid;
      ctx.globalAlpha = isOuter ? 0.98 : 0.80;
      ctx.fillRect(0, yy - lw / 2, W, lw);
      bctx.fillStyle = isOuter ? '#242424' : '#404040';
      bctx.fillRect(0, yy - lw / 2, W, lw);
      rctx.fillStyle = isOuter ? '#484848' : '#646464';
      rctx.fillRect(0, yy - lw / 2, W, lw);
    });
    ctx.globalAlpha = 1;

    if (mode === 'meridian') {
      // 汉风回纹边饰（更立体微暗槽衬托）
      var step = 32;
      var drawFret = function (yt, yb) {
        var hh = yb - yt, m = 3;
        ctx.strokeStyle = goldDim;
        ctx.lineWidth = 2.4;
        ctx.globalAlpha = 0.56;
        bctx.strokeStyle = '#303030';
        bctx.lineWidth = 2.4;
        for (var xx = 0; xx < W; xx += step) {
          [ctx, bctx].forEach(function (g2) {
            g2.beginPath();
            g2.moveTo(xx + 2, yb - m);
            g2.lineTo(xx + 2, yt + m);
            g2.lineTo(xx + step - 6, yt + m);
            g2.lineTo(xx + step - 6, yb - m - 2);
            g2.lineTo(xx + 12, yb - m - 2);
            g2.lineTo(xx + 12, yt + m + hh * 0.44);
            g2.lineTo(xx + step - 14, yt + m + hh * 0.44);
            g2.stroke();
          });
        }
        ctx.globalAlpha = 1;
      };
      drawFret(42, 66);
      drawFret(H - 66, H - 42);

      // 120 刻分度线
      for (var k = 0; k < 120; k++) {
        var kx = (k / 120) * W;
        var major = k % 10 === 0, mid = k % 5 === 0;
        var len = major ? 32 : mid ? 20 : 12;
        var kw = major ? 5.2 : mid ? 2.6 : 1.8;
        ctx.fillStyle = major ? gold : goldDim;
        ctx.globalAlpha = major ? 0.98 : mid ? 0.72 : 0.48;
        ctx.fillRect(kx - kw / 2, 70, kw, len);
        ctx.fillRect(kx - kw / 2, H - 70 - len, kw, len);
        bctx.fillStyle = major ? '#141414' : '#343434';
        bctx.fillRect(kx - kw / 2, 70, kw, len);
        bctx.fillRect(kx - kw / 2, H - 70 - len, kw, len);
        if (major) {
          rctx.fillStyle = '#484848';
          rctx.fillRect(kx - kw / 2, 70, kw, len);
          rctx.fillRect(kx - kw / 2, H - 70 - len, kw, len);
        }
      }
      ctx.globalAlpha = 1;

      // 十二辰错泥金铭文（700 66px + 阴刻微深底影）
      var branches = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
      var font = '700 66px "SimSun", "STSong", "KaiTi", serif';
      [ctx, bctx, rctx].forEach(function (g2) {
        g2.font = font;
        g2.textAlign = 'center';
        g2.textBaseline = 'middle';
      });
      branches.forEach(function (ch, idx) {
        var cx = ((idx + 0.5) / 12) * W;
        ctx.fillStyle = 'rgba(20, 14, 8, 0.9)';
        ctx.fillText(ch, cx + 2.5, H / 2 + 2.5);
        ctx.strokeStyle = 'rgba(24, 18, 12, 0.65)';
        ctx.lineWidth = 4;
        ctx.strokeText(ch, cx, H / 2);
        ctx.fillStyle = gold;
        ctx.fillText(ch, cx, H / 2);
        bctx.fillStyle = '#141414';
        bctx.fillText(ch, cx, H / 2);
        rctx.fillStyle = '#424242';
        rctx.fillText(ch, cx, H / 2);
      });
    } else {
      // 内环精密百刻与二十四主刻菱形金钉
      for (var j = 0; j < 144; j++) {
        var jx = (j / 144) * W;
        var isMaj = j % 6 === 0, isMid = j % 3 === 0;
        var jlen = isMaj ? 68 : isMid ? 42 : 24;
        var jw = isMaj ? 5.6 : isMid ? 2.8 : 2.0;
        if (isMaj) {
          ctx.fillStyle = 'rgba(20, 14, 8, 0.65)';
          ctx.fillRect(jx - jw / 2 - 1, H / 2 - jlen / 2 - 1, jw + 2, jlen + 2);
        }
        ctx.fillStyle = isMaj ? gold : goldDim;
        ctx.globalAlpha = isMaj ? 0.98 : isMid ? 0.72 : 0.48;
        ctx.fillRect(jx - jw / 2, H / 2 - jlen / 2, jw, jlen);
        bctx.fillStyle = isMaj ? '#161616' : '#363636';
        bctx.fillRect(jx - jw / 2, H / 2 - jlen / 2, jw, jlen);
        if (isMaj) {
          rctx.fillStyle = '#464646';
          rctx.fillRect(jx - jw / 2, H / 2 - jlen / 2, jw, jlen);
          // 菱形金钉装饰
          ctx.beginPath();
          ctx.moveTo(jx, H / 2 - 64);
          ctx.lineTo(jx + 9, H / 2 - 51);
          ctx.lineTo(jx, H / 2 - 38);
          ctx.lineTo(jx - 9, H / 2 - 51);
          ctx.closePath();
          ctx.fill();
          bctx.fillStyle = '#c8c8c8';
          bctx.beginPath();
          bctx.moveTo(jx, H / 2 - 64);
          bctx.lineTo(jx + 9, H / 2 - 51);
          bctx.lineTo(jx, H / 2 - 38);
          bctx.lineTo(jx - 9, H / 2 - 51);
          bctx.closePath();
          bctx.fill();
          // 底部对称小菱钉
          ctx.beginPath();
          ctx.moveTo(jx, H / 2 + 62);
          ctx.lineTo(jx + 6, H / 2 + 52);
          ctx.lineTo(jx, H / 2 + 42);
          ctx.lineTo(jx - 6, H / 2 + 52);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }

    return {
      map: configureTex(THREE, c, true, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
      bumpMap: configureTex(THREE, b, false, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
      roughnessMap: configureTex(THREE, r, false, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
    };
  }

  /* 实心乌青铸铜天球贴图（1024×512 · 260 处微锻造铸斑 + 独立凹凸/粗糙度 + 清晰错暗金经纬嵌丝） */
  function makeCelestialGlobeTexture(THREE) {
    var W = 1024, H = 512;
    var pairC = makeCanvas(W, H), c = pairC[0], ctx = pairC[1];
    var pairB = makeCanvas(W, H), b = pairB[0], bctx = pairB[1];
    var pairR = makeCanvas(W, H), r = pairR[0], rctx = pairR[1];
    var rand = seeded(6673);

    ctx.fillStyle = '#342e27';
    ctx.fillRect(0, 0, W, H);
    bctx.fillStyle = '#808080';
    bctx.fillRect(0, 0, W, H);
    rctx.fillStyle = '#929292';
    rctx.fillRect(0, 0, W, H);

    // 260 处微锻造铸斑颗粒（小半径渐变斑点 + 冷铸金属凹凸与光泽变化）
    for (var i = 0; i < 260; i++) {
      var x = rand() * W, y = rand() * H, rad = 8 + rand() * 34;
      var pick = rand();
      var g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      if (pick > 0.68) {
        g.addColorStop(0, 'rgba(56, 84, 72, 0.24)');
        g.addColorStop(1, 'rgba(56, 84, 72, 0)');
      } else if (pick > 0.34) {
        g.addColorStop(0, 'rgba(88, 72, 50, 0.22)');
        g.addColorStop(1, 'rgba(88, 72, 50, 0)');
      } else {
        g.addColorStop(0, 'rgba(18, 15, 12, 0.34)');
        g.addColorStop(1, 'rgba(18, 15, 12, 0)');
      }
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);

      var bv = Math.round(108 + rand() * 44);
      var bg = bctx.createRadialGradient(x, y, 0, x, y, rad * 0.6);
      bg.addColorStop(0, 'rgba(' + bv + ',' + bv + ',' + bv + ',0.32)');
      bg.addColorStop(1, 'rgba(128,128,128,0)');
      bctx.fillStyle = bg;
      bctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);

      var rv = Math.round(115 + rand() * 78);
      rctx.fillStyle = 'rgba(' + rv + ',' + rv + ',' + rv + ',0.28)';
      rctx.fillRect(x - rad * 0.4, y - rad * 0.4, rad * 0.8, rad * 0.8);
    }

    // 细微铸造沙眼微粒噪点（增强冷铸近景肌理）
    for (var n = 0; n < 1400; n++) {
      var nx = rand() * W, ny = rand() * H, ns = 1 + rand() * 2;
      var nv = rand() > 0.5 ? 168 : 88;
      bctx.fillStyle = 'rgba(' + nv + ',' + nv + ',' + nv + ',0.28)';
      bctx.fillRect(nx, ny, ns, ns);
      ctx.fillStyle = rand() > 0.5 ? 'rgba(120,104,80,0.08)' : 'rgba(14,12,10,0.12)';
      ctx.fillRect(nx, ny, ns, ns);
    }

    // 12 条经线与 5 条纬线：更清晰错暗金嵌丝 + 阴刻凹槽
    var goldLine = 'rgba(222, 188, 122, 0.62)';
    var goldMain = 'rgba(235, 202, 134, 0.84)';
    for (var lon = 0; lon < 12; lon++) {
      var lx = (lon / 12) * W;
      var isMainLon = lon % 3 === 0;
      var lw = isMainLon ? 4.0 : 2.0;
      // 凹槽暗边
      ctx.strokeStyle = 'rgba(12, 10, 8, 0.72)';
      ctx.lineWidth = lw + 2.4;
      ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx, H); ctx.stroke();
      // 金丝
      ctx.strokeStyle = isMainLon ? goldMain : goldLine;
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx, H); ctx.stroke();
      // 凹凸与亮金光滑度
      bctx.strokeStyle = '#282828';
      bctx.lineWidth = lw + 1;
      bctx.beginPath(); bctx.moveTo(lx, 0); bctx.lineTo(lx, H); bctx.stroke();
      rctx.strokeStyle = isMainLon ? '#464646' : '#5c5c5c';
      rctx.lineWidth = lw;
      rctx.beginPath(); rctx.moveTo(lx, 0); rctx.lineTo(lx, H); rctx.stroke();
    }
    for (var lat = 1; lat <= 5; lat++) {
      var ly = (lat / 6) * H;
      var isEq = lat === 3;
      var ltw = isEq ? 6.5 : 2.2;
      ctx.strokeStyle = 'rgba(12, 10, 8, 0.72)';
      ctx.lineWidth = ltw + 2.4;
      ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(W, ly); ctx.stroke();
      ctx.strokeStyle = isEq ? goldMain : goldLine;
      ctx.lineWidth = ltw;
      ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(W, ly); ctx.stroke();
      bctx.strokeStyle = isEq ? '#1c1c1c' : '#2e2e2e';
      bctx.lineWidth = ltw + 1;
      bctx.beginPath(); bctx.moveTo(0, ly); bctx.lineTo(W, ly); bctx.stroke();
      rctx.strokeStyle = isEq ? '#404040' : '#5c5c5c';
      rctx.lineWidth = ltw;
      rctx.beginPath(); rctx.moveTo(0, ly); rctx.lineTo(W, ly); rctx.stroke();
    }

    // 赤道带 72 齿细密金刻度（球体旋转方向感一眼可读）
    for (var t = 0; t < 72; t++) {
      var tx = (t / 72) * W;
      var maj = t % 6 === 0;
      var th = maj ? 34 : 18;
      var tw = maj ? 3.6 : 1.8;
      ctx.fillStyle = maj ? '#edd08e' : '#cca868';
      ctx.fillRect(tx - tw / 2, H / 2 - th / 2, tw, th);
      bctx.fillStyle = '#1f1f1f';
      bctx.fillRect(tx - tw / 2, H / 2 - th / 2, tw, th);
      rctx.fillStyle = '#484848';
      rctx.fillRect(tx - tw / 2, H / 2 - th / 2, tw, th);
    }

    // 南北两极暗金圈衬边
    ctx.fillStyle = 'rgba(218, 184, 118, 0.42)';
    ctx.fillRect(0, 26, W, 5);
    ctx.fillRect(0, H - 31, W, 5);

    return {
      map: configureTex(THREE, c, true, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
      bumpMap: configureTex(THREE, b, false, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
      roughnessMap: configureTex(THREE, r, false, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping),
    };
  }

  /* 高级拉丝哑光鎏金粗糙度贴图 */
  function makeBrushedGiltTexture(THREE) {
    var pairR = makeCanvas(512, 256), r = pairR[0], rctx = pairR[1];
    rctx.fillStyle = '#565656';
    rctx.fillRect(0, 0, 512, 256);
    var rand = seeded(7499);
    for (var y = 0; y < 256; y++) {
      var v = Math.round(64 + rand() * 54);
      rctx.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
      rctx.fillRect(0, y, 512, 1);
    }
    return configureTex(THREE, r, false, THREE.RepeatWrapping, THREE.RepeatWrapping);
  }

  global.ORB22_V2_TEXTURES = {
    createMuseumEnv: createMuseumEnv,
    makeBronzeTrackTexture: makeBronzeTrackTexture,
    makeCelestialGlobeTexture: makeCelestialGlobeTexture,
    makeBrushedGiltTexture: makeBrushedGiltTexture,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
