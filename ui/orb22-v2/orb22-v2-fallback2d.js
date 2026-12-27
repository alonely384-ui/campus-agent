/* 无 WebGL / 2D 降级：A 版精密青铜浑天仪专属 Canvas 2D 绘制（支持 4 档调速、静止休眠与前后遮挡） */
(function (global) {
  'use strict';

  var SPEED_MULTS = { still: 0, slow: 0.55, standard: 1.0, fast: 1.85 };

  function createFallback2D(canvas, initialSpeed) {
    var ctx = canvas.getContext('2d');
    var state = 'idle';
    var speedId = SPEED_MULTS[initialSpeed] !== undefined ? initialSpeed : 'standard';
    var t = 0;
    var hoverScale = 1;
    var rotO = 0.24;
    var rotI = -0.58;

    function drawArcHalf(R, rx, ry, rot, lw, color, rimColor, front) {
      ctx.save();
      ctx.rotate(rot);
      ctx.lineCap = 'round';
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx * R, ry * R, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
      ctx.stroke();

      // 同心金属中脊高光线（不偏移、无切口毛刺）
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = Math.max(1.0, lw * 0.22);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx * R, ry * R, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    function render(dt) {
      if (!ctx) return;
      var w = canvas.clientWidth || 64;
      var h = canvas.clientHeight || 64;
      var dpr = Math.min(global.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      var step = Math.min(0.05, Math.max(0.001, dt || 0.016));
      var mult = SPEED_MULTS[speedId];
      var targetScale = state === 'hover' ? 1.05 : state === 'active' ? 1.02 : 1.0;
      hoverScale += (targetScale - hoverScale) * Math.min(1, step * 8);

      if (mult > 0) {
        var spd = mult * (state === 'hover' ? 1.48 : state === 'active' ? 0.64 : 1.0);
        t += step * spd;
        rotO = 0.24 + Math.sin(t * 0.55) * 0.16;
        rotI = -0.58 + t * 0.34;
      }

      var cx = w / 2;
      var cy = h / 2 + (mult > 0 ? Math.sin(t * 1.35) * Math.min(w, h) * 0.012 : 0);
      var R = Math.min(w, h) * 0.40 * hoverScale;

      ctx.save();
      ctx.translate(cx, cy);

      // 后半厚轨道（被实心乌青铸铜天球真实遮挡）
      drawArcHalf(R, 0.98, 0.44, rotO, Math.max(3.5, R * 0.22), '#4e3f2d', '#b89457', false);
      drawArcHalf(R, 0.78, 0.34, rotI, Math.max(2.5, R * 0.16), '#6b5539', '#d2b06f', false);

      // 实心乌青铸铜天球
      var gr = ctx.createRadialGradient(-R * 0.18, -R * 0.22, R * 0.04, 0, 0, R * 0.56);
      gr.addColorStop(0, '#72634f');
      gr.addColorStop(0.50, '#3e362c');
      gr.addColorStop(1, '#1c1814');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.54, 0, Math.PI * 2);
      ctx.fill();

      // 暗金经纬线
      ctx.strokeStyle = 'rgba(224, 190, 122, 0.52)';
      ctx.lineWidth = Math.max(0.8, R * 0.025);
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 0.26, R * 0.53, 0, 0, Math.PI * 2);
      ctx.stroke();

      // 实体鎏金赤道腰箍
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#e2c07a';
      ctx.lineWidth = Math.max(1.8, R * 0.08);
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 0.525, R * 0.13, 0.06, 0, Math.PI);
      ctx.stroke();
      ctx.restore();

      // 上下双极黄铜轴帽
      ctx.fillStyle = '#c8a666';
      ctx.beginPath();
      ctx.ellipse(0, -R * 0.54, R * 0.11, R * 0.055, 0, 0, Math.PI * 2);
      ctx.ellipse(0, R * 0.54, R * 0.11, R * 0.055, 0, 0, Math.PI * 2);
      ctx.fill();

      // 前半厚轨道（压在天球前方形成扎实遮挡）
      drawArcHalf(R, 0.78, 0.34, rotI, Math.max(2.5, R * 0.16), '#856b48', '#edd08e', true);
      drawArcHalf(R, 0.98, 0.44, rotO, Math.max(3.5, R * 0.22), '#6d573c', '#edd08e', true);

      // 4 处乌铜方榫点缀
      ctx.save();
      ctx.rotate(rotO);
      ctx.fillStyle = '#2d261f';
      [-R * 0.98, R * 0.98].forEach(function (px) {
        ctx.fillRect(px - R * 0.07, -R * 0.09, R * 0.14, R * 0.18);
        ctx.fillStyle = '#edd08e';
        ctx.beginPath();
        ctx.arc(px, 0, R * 0.032, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2d261f';
      });
      ctx.restore();

      ctx.restore();
    }

    return {
      setSpeed: function (next) {
        if (SPEED_MULTS[next] !== undefined) speedId = next;
      },
      getSpeed: function () { return speedId; },
      setState: function (next) { state = next; },
      isSleeping: function () {
        var targetScale = state === 'hover' ? 1.05 : state === 'active' ? 1.02 : 1.0;
        return SPEED_MULTS[speedId] === 0 && Math.abs(targetScale - hoverScale) < 0.002;
      },
      getAngles: function () {
        return { outerY: Number(rotO.toFixed(5)), innerX: Number(rotI.toFixed(5)) };
      },
      render: render,
      dispose: function () {},
    };
  }

  global.ORB22_V2_FALLBACK2D = { createFallback2D: createFallback2D };
})(typeof globalThis !== 'undefined' ? globalThis : window);
