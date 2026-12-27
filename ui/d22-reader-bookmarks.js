/* 衡简阅读器第二轮精修 · 博物院级古风书签材质渲染（D21-READER22-V2）
   彻底告别简笔画：银杏叶（真实分叉叶脉/渐变/卷边/投影）、羽翎（微弯羽轴/蓬松细绒/羽裂羽丝/光泽层次）、竹简（纤维/编绳/篆刻） */
(function (global) {
  'use strict';

  var STYLES = [
    { id: 'ginkgo', name: '银杏叶', desc: '秋金卷边 · 18 脉分叉' },
    { id: 'feather', name: '羽翎', desc: '墨青金羽 · 细绒羽丝' },
    { id: 'bamboo', name: '竹简', desc: '素竹纤维 · 篆刻朱印' },
  ];

  var STYLE_MAP = {};
  STYLES.forEach(function (s) { STYLE_MAP[s.id] = s; });

  var uid = 0;

  function renderGinkgo(p, w, h, compact) {
    // 真实放射分叉叶脉（18 条主次脉，带深赭暗脉 + 暖黄高光伴随脉）
    var veins = [
      'M32 76 C31 66 26 54 18 43 M26 54 C24 49 22 45 20 41',
      'M32 76 C30 64 23 50 13 42 M23 50 C19 46 16 44 12 43',
      'M32 76 C29 66 19 56 10 51 M19 56 C15 54 12 53 9 54',
      'M32 76 C28 69 17 64 8 62',
      'M32 76 C28 72 19 71 11 72',
      'M32 76 C31 63 29 50 26 37 M29 50 C28 45 27 40 28 36',
      'M32 76 C32 64 31 53 31 46',
      'M32 76 C33 63 36 50 39 37 M36 50 C37 44 37 40 36 36',
      'M32 76 C34 65 39 53 46 41 M39 53 C42 47 44 43 45 39',
      'M32 76 C35 64 43 51 52 43 M43 51 C47 47 50 45 53 45',
      'M32 76 C36 67 45 57 55 52 M45 57 C49 55 52 54 56 56',
      'M32 76 C37 70 46 65 56 64',
      'M32 76 C37 73 45 72 53 73',
    ];
    var veinPaths = veins.map(function (d) {
      return '<path d="' + d + '" fill="none" stroke="#8f5314" stroke-width="0.62" opacity="0.54" stroke-linecap="round"/>' +
        '<path d="' + d + '" fill="none" stroke="#fff0b3" stroke-width="0.32" opacity="0.45" transform="translate(0.45,0.2)" stroke-linecap="round"/>';
    }).join('');

    var filterAttr = compact ? '' : ' filter="url(#' + p + 'sh)"';

    return (
      '<svg viewBox="0 0 64 152" width="' + w + '" height="' + h + '" aria-hidden="true">' +
      '<defs>' +
      '<filter id="' + p + 'sh" x="-28%" y="-10%" width="156%" height="128%">' +
      '<feDropShadow dx="1.8" dy="3.6" stdDeviation="2.6" flood-color="#3a2810" flood-opacity="0.28"/>' +
      '</filter>' +
      '<linearGradient id="' + p + 'main" x1="0.18" y1="0.92" x2="0.82" y2="0.06">' +
      '<stop offset="0%" stop-color="#a5862c"/>' +
      '<stop offset="18%" stop-color="#d4a435"/>' +
      '<stop offset="52%" stop-color="#f2cf62"/>' +
      '<stop offset="82%" stop-color="#e5ae36"/>' +
      '<stop offset="100%" stop-color="#b97720"/>' +
      '</linearGradient>' +
      '<radialGradient id="' + p + 'glow" cx="0.34" cy="0.36" r="0.65">' +
      '<stop offset="0%" stop-color="#fff4bf" stop-opacity="0.62"/>' +
      '<stop offset="55%" stop-color="#f5c953" stop-opacity="0.08"/>' +
      '<stop offset="100%" stop-color="#9e5a16" stop-opacity="0.24"/>' +
      '</radialGradient>' +
      '<linearGradient id="' + p + 'curl" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#8b4d12"/>' +
      '<stop offset="100%" stop-color="#5d320b"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + p + 'cord" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="#8f5d1e"/>' +
      '<stop offset="48%" stop-color="#e2bd6d"/>' +
      '<stop offset="100%" stop-color="#7c4e16"/>' +
      '</linearGradient>' +
      '<radialGradient id="' + p + 'bead" cx="0.35" cy="0.32" r="0.68">' +
      '<stop offset="0%" stop-color="#f9df96"/>' +
      '<stop offset="55%" stop-color="#c97d22"/>' +
      '<stop offset="100%" stop-color="#6e360c"/>' +
      '</radialGradient>' +
      '</defs>' +
      // 顶部压纸金丝扣与双股编绦
      '<rect x="27" y="0" width="10" height="12" rx="1.5" fill="url(#' + p + 'cord)" stroke="#704714" stroke-width="0.6"/>' +
      '<line x1="27" y1="5" x2="37" y2="5" stroke="#fff0bf" stroke-width="0.7" opacity="0.55"/>' +
      '<path d="M31.2 11 C31 20 31.6 30 32 38" fill="none" stroke="#9e6d24" stroke-width="1.6"/>' +
      '<path d="M32.8 11 C33 20 32.4 30 32 38" fill="none" stroke="#e2ba62" stroke-width="0.9"/>' +
      // 叶片主体组合（带纸面投影）
      '<g' + filterAttr + '>' +
      // 背面微卷折暗面（左侧与右上微翻）
      '<path d="M8 61 C5 51 9 39 17 34 C15 41 12 52 13 62 Z" fill="url(#' + p + 'curl)" opacity="0.62"/>' +
      '<path d="M56 62 C59 52 55 41 47 35 C49 42 52 53 51 63 Z" fill="url(#' + p + 'curl)" opacity="0.52"/>' +
      // 主扇形波浪双裂银杏叶
      '<path d="M32 78 C24 77 14 75 9 72 C6 69 6 65 8 62 C7 56 8 49 11 45 C12 40 16 36 20 34 C24 32 28 33 30 36 C31 40 31 45 32 50 C33 44 34 39 36 35 C38 32 43 32 47 35 C51 38 54 42 54 47 C57 52 57 58 56 64 C58 67 57 71 53 73 C47 76 39 77 32 78 Z" ' +
      'fill="url(#' + p + 'main)" stroke="#8d5314" stroke-width="0.95" stroke-linejoin="round"/>' +
      // 光泽叠加层（营造叶片立体微拱弧度）
      '<path d="M32 78 C24 77 14 75 9 72 C6 69 6 65 8 62 C7 56 8 49 11 45 C12 40 16 36 20 34 C24 32 28 33 30 36 C31 40 31 45 32 50 C33 44 34 39 36 35 C38 32 43 32 47 35 C51 38 54 42 54 47 C57 52 57 58 56 64 C58 67 57 71 53 73 C47 76 39 77 32 78 Z" ' +
      'fill="url(#' + p + 'glow)"/>' +
      // 真实放射分叉叶脉
      veinPaths +
      // 叶缘亮金卷边高光弧（凸显厚度与微翘质感）
      '<path d="M12 46 C14 39 19 35 24 34 M38 35 C43 34 49 38 52 44 M10 70 C16 74 23 76 30 76.5" fill="none" stroke="#fff3c4" stroke-width="1.15" opacity="0.72" stroke-linecap="round"/>' +
      // 叶基琥珀微斑
      '<path d="M28 73 Q32 78 36 73" fill="#7a4c14" opacity="0.28"/>' +
      // 自然微弯叶柄（带阴影边与亮脊）
      '<path d="M32 77 C31.5 92 33.8 108 32.2 126" fill="none" stroke="#7c4a12" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M31.6 77 C31.2 92 33.4 108 31.9 126" fill="none" stroke="#e4bc61" stroke-width="0.85" stroke-linecap="round"/>' +
      // 丝结与琥珀坠珠
      '<circle cx="32.2" cy="127" r="2.2" fill="#9a3c28"/>' +
      '<circle cx="32.2" cy="133.5" r="4.6" fill="url(#' + p + 'bead)" stroke="#6e3a0f" stroke-width="0.65"/>' +
      '<ellipse cx="30.6" cy="131.8" rx="1.5" ry="1.0" fill="#fff5d1" opacity="0.72" transform="rotate(-25 30.6 131.8)"/>' +
      // 尾端小流苏
      '<path d="M32.2 138 L32.2 148 M30.4 139 L28.5 147 M34 139 L36 147" stroke="#b57b28" stroke-width="1.05" stroke-linecap="round"/>' +
      '</g></svg>'
    );
  }

  function renderFeather(p, w, h, compact) {
    // 羽根蓬松细绒毛丝（左右 10 组微曲细丝）
    var downBarbs = '';
    for (var d = 0; d < 5; d++) {
      var dy = 104 + d * 4.4;
      var spread = 8 + d * 2.1;
      downBarbs += '<path d="M32.2 ' + dy + ' Q' + (32.2 - spread * 0.65) + ' ' + (dy - 2.5) + ' ' + (32.2 - spread) + ' ' + (dy + 4.5) + '" fill="none" stroke="#8da6ab" stroke-width="0.65" opacity="0.78" stroke-linecap="round"/>';
      downBarbs += '<path d="M32.2 ' + dy + ' Q' + (32.2 + spread * 0.65) + ' ' + (dy - 2.2) + ' ' + (32.2 + spread * 0.95) + ' ' + (dy + 4.2) + '" fill="none" stroke="#b8c9cb" stroke-width="0.62" opacity="0.72" stroke-linecap="round"/>';
    }

    // 44 条极细斜向平行羽丝纹理（贴合墨青→金羽弧度）
    var barbs = '';
    for (var i = 0; i < 22; i++) {
      var t = i / 21;
      var y0 = 24 + t * 76;
      var env = Math.sin(Math.pow(t, 0.85) * Math.PI);
      var lx = 31.8 - (6 + env * 14.5) - (i === 7 || i === 13 ? -4 : 0);
      var rx = 32.2 + (5 + env * 17.5) - (i === 5 || i === 12 ? -5 : 0);
      var spineX = 32 + Math.sin(t * Math.PI) * -1.4;
      var colL = t < 0.35 ? '#d9ebf0' : (t < 0.7 ? '#8dc3c4' : '#f4d58f');
      var colR = t < 0.3 ? '#f7e5b4' : (t < 0.68 ? '#b3d7d6' : '#f5d484');
      barbs += '<path d="M' + spineX.toFixed(1) + ' ' + y0.toFixed(1) + ' Q' + ((spineX + lx) / 2).toFixed(1) + ' ' + (y0 - 4.2).toFixed(1) + ' ' + lx.toFixed(1) + ' ' + (y0 + 1.5).toFixed(1) + '" fill="none" stroke="' + colL + '" stroke-width="0.58" opacity="0.48" stroke-linecap="round"/>';
      barbs += '<path d="M' + spineX.toFixed(1) + ' ' + y0.toFixed(1) + ' Q' + ((spineX + rx) / 2).toFixed(1) + ' ' + (y0 - 5.2).toFixed(1) + ' ' + rx.toFixed(1) + ' ' + (y0 + 0.8).toFixed(1) + '" fill="none" stroke="' + colR + '" stroke-width="0.58" opacity="0.52" stroke-linecap="round"/>';
    }

    var filterAttr = compact ? '' : ' filter="url(#' + p + 'fsh)"';

    return (
      '<svg viewBox="0 0 64 152" width="' + w + '" height="' + h + '" aria-hidden="true">' +
      '<defs>' +
      '<filter id="' + p + 'fsh" x="-28%" y="-10%" width="156%" height="128%">' +
      '<feDropShadow dx="1.8" dy="3.4" stdDeviation="2.5" flood-color="#132536" flood-opacity="0.28"/>' +
      '</filter>' +
      '<linearGradient id="' + p + 'fl" x1="0.1" y1="0" x2="0.95" y2="1">' +
      '<stop offset="0%" stop-color="#11273f"/>' +
      '<stop offset="32%" stop-color="#1c4a64"/>' +
      '<stop offset="64%" stop-color="#2e6f73"/>' +
      '<stop offset="86%" stop-color="#a88136"/>' +
      '<stop offset="100%" stop-color="#edd088"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + p + 'fr" x1="0.85" y1="0" x2="0.1" y2="1">' +
      '<stop offset="0%" stop-color="#183856"/>' +
      '<stop offset="30%" stop-color="#285f74"/>' +
      '<stop offset="60%" stop-color="#4c8c86"/>' +
      '<stop offset="84%" stop-color="#c99e46"/>' +
      '<stop offset="100%" stop-color="#f7dfa0"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + p + 'sheen" x1="0" y1="0.2" x2="1" y2="0.5">' +
      '<stop offset="0%" stop-color="#e3f3f5" stop-opacity="0"/>' +
      '<stop offset="45%" stop-color="#f9f3e2" stop-opacity="0.28"/>' +
      '<stop offset="100%" stop-color="#d2b068" stop-opacity="0"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + p + 'shaft" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="#c4a671"/>' +
      '<stop offset="48%" stop-color="#fffaf0"/>' +
      '<stop offset="100%" stop-color="#8c6e3d"/>' +
      '</linearGradient>' +
      '</defs>' +
      // 顶部丝绦扣
      '<rect x="28" y="0" width="8" height="10" rx="1.5" fill="#b57b28" stroke="#754c14" stroke-width="0.6"/>' +
      '<path d="M32 9 C32 14 31.8 18 32 22" fill="none" stroke="#c8963e" stroke-width="1.3"/>' +
      '<g' + filterAttr + '>' +
      // 羽根蓬松细绒
      downBarbs +
      // 左羽片（非对称轮廓 + 自然 V 形羽裂缺口）
      '<path d="M31.8 20 C24 27 18 38 15 49 L21.5 51 L13.5 55 C12 66 13.5 76 17 85 L22.8 84 L18.6 90 C22 97 27 101 31.8 103 Z" ' +
      'fill="url(#' + p + 'fl)" stroke="#102438" stroke-width="0.65" opacity="0.96"/>' +
      // 右羽片（略宽舒展 + 自然层次裂隙）
      '<path d="M32.2 20 C41 26 47 36 49.5 47 L42 50 L50.8 53 C52 65 49.5 77 45.5 86 L39.2 84.5 L43.5 91 C40 97 36 101 32.2 103 Z" ' +
      'fill="url(#' + p + 'fr)" stroke="#163047" stroke-width="0.65" opacity="0.96"/>' +
      // 羽面光泽过渡带
      '<ellipse cx="33" cy="56" rx="16" ry="30" fill="url(#' + p + 'sheen)"/>' +
      // 44 条极细羽丝纹理
      barbs +
      // 羽尖金辉点缀
      '<path d="M29 24 Q32 19 35 25 Q32 30 29 24 Z" fill="#f3d68f" opacity="0.45"/>' +
      // 贯通全长自然微弯象牙亮脊羽轴（由粗渐细）
      '<path d="M32 18 C30.6 46 30.8 78 32.6 112 L33.8 144 C33.8 146 32.4 146 32.0 144 L30.8 112 C29.8 78 30.2 46 31.6 18 Z" fill="url(#' + p + 'shaft)"/>' +
      // 羽轴极细高光脊线
      '<path d="M31.9 21 C30.7 48 31.1 80 32.7 120" fill="none" stroke="#fffdf7" stroke-width="0.7" opacity="0.88" stroke-linecap="round"/>' +
      '</g></svg>'
    );
  }

  function renderBamboo(p, w, h, compact) {
    var fibers = '';
    for (var i = 0; i < 8; i++) {
      var fx = 19 + i * 3.4;
      fibers += '<line x1="' + fx.toFixed(1) + '" y1="16" x2="' + fx.toFixed(1) + '" y2="128" stroke="#9e8750" stroke-width="0.45" opacity="' + (i % 2 === 0 ? '0.26' : '0.14') + '"/>';
    }
    var filterAttr = compact ? '' : ' filter="url(#' + p + 'bsh)"';
    return (
      '<svg viewBox="0 0 64 152" width="' + w + '" height="' + h + '" aria-hidden="true">' +
      '<defs>' +
      '<filter id="' + p + 'bsh" x="-28%" y="-10%" width="156%" height="128%">' +
      '<feDropShadow dx="1.8" dy="3.4" stdDeviation="2.4" flood-color="#3a2f1a" flood-opacity="0.28"/>' +
      '</filter>' +
      '<linearGradient id="' + p + 'bslab" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="#c9b683"/>' +
      '<stop offset="22%" stop-color="#ede3c4"/>' +
      '<stop offset="56%" stop-color="#f7f1de"/>' +
      '<stop offset="86%" stop-color="#d8c796"/>' +
      '<stop offset="100%" stop-color="#ab9662"/>' +
      '</linearGradient>' +
      '</defs>' +
      '<rect x="27" y="0" width="10" height="11" rx="1.4" fill="#9c7030" stroke="#6d4a18" stroke-width="0.6"/>' +
      '<path d="M32 10 L32 17" stroke="#855a26" stroke-width="1.8"/>' +
      '<g' + filterAttr + '>' +
      '<rect x="16" y="15" width="32" height="114" rx="4" fill="url(#' + p + 'bslab)" stroke="#8e7544" stroke-width="1.05"/>' +
      // 纵行竹纤维细纹
      fibers +
      // 内收倒角亮边
      '<line x1="18.2" y1="18" x2="18.2" y2="126" stroke="#fffdf2" stroke-width="0.85" opacity="0.58"/>' +
      // 上下竹节高低光
      '<rect x="16" y="34" width="32" height="4" fill="#c3ad78" opacity="0.55"/>' +
      '<line x1="16" y1="34" x2="48" y2="34" stroke="#7d6639" stroke-width="0.9"/>' +
      '<line x1="16" y1="38.5" x2="48" y2="38.5" stroke="#fff8e0" stroke-width="0.8" opacity="0.7"/>' +
      '<rect x="16" y="96" width="32" height="4" fill="#c3ad78" opacity="0.55"/>' +
      '<line x1="16" y1="96" x2="48" y2="96" stroke="#7d6639" stroke-width="0.9"/>' +
      '<line x1="16" y1="100.5" x2="48" y2="100.5" stroke="#fff8e0" stroke-width="0.8" opacity="0.7"/>' +
      // 立体交叉双道麻编绳
      '<path d="M13.5 31 Q32 35 50.5 31 M13.5 33 Q32 37 50.5 33" fill="none" stroke="#5d4227" stroke-width="1.3"/>' +
      '<path d="M13.5 99 Q32 103 50.5 99 M13.5 101 Q32 105 50.5 101" fill="none" stroke="#5d4227" stroke-width="1.3"/>' +
      // 微凹篆风“衡”字
      '<text x="32.4" y="65.6" text-anchor="middle" font-family="KaiTi, STKaiti, SimSun, serif" font-size="22" font-weight="700" fill="#fffaf0" opacity="0.72">衡</text>' +
      '<text x="32" y="65" text-anchor="middle" font-family="KaiTi, STKaiti, SimSun, serif" font-size="22" font-weight="700" fill="#543e21">衡</text>' +
      // 古旧朱砂印章
      '<rect x="26" y="74" width="12" height="12" rx="1.6" fill="#9c2c22" stroke="#6d1c15" stroke-width="0.7"/>' +
      '<text x="32" y="83" text-anchor="middle" font-family="KaiTi, SimSun, serif" font-size="8.2" font-weight="700" fill="#f9eadb">简</text>' +
      // 底部双股流苏
      '<path d="M32 129 L32 138" stroke="#963628" stroke-width="1.9"/>' +
      '<circle cx="32" cy="138.5" r="2.6" fill="#b57b28"/>' +
      '<path d="M29.5 140 L27 150 M31.2 140 L30.2 150.5 M32.8 140 L33.8 150.5 M34.5 140 L37 150" stroke="#9c3a2c" stroke-width="1.05" stroke-linecap="round"/>' +
      '</g></svg>'
    );
  }

  function renderBookmarkSvg(styleId, compact) {
    uid += 1;
    var prefix = 'r22bm' + uid + '_';
    var w = compact ? 22 : 46;
    var h = compact ? 34 : 110;
    if (styleId === 'feather') return renderFeather(prefix, w, h, compact);
    if (styleId === 'bamboo') return renderBamboo(prefix, w, h, compact);
    return renderGinkgo(prefix, w, h, compact);
  }

  function createPageBookmarkEl(bookmark, handlers) {
    var styleId = STYLE_MAP[bookmark.style] ? bookmark.style : 'ginkgo';
    var meta = STYLE_MAP[styleId];
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'page-bookmark style-' + styleId;
    btn.dataset.page = String(bookmark.page);
    btn.dataset.style = styleId;
    btn.title = '第 ' + bookmark.page + ' 页书签（' + meta.name + '）· 点击切换样式或取下';
    btn.setAttribute('aria-label', '第 ' + bookmark.page + ' 页古风书签：' + meta.name);
    btn.innerHTML = renderBookmarkSvg(styleId, false) +
      '<span class="bm-tip">第 ' + bookmark.page + ' 页 · ' + meta.name + '</span>';
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (handlers && typeof handlers.onClick === 'function') {
        handlers.onClick(bookmark, btn);
      }
    });
    return btn;
  }

  global.READER22_V2_BOOKMARKS = {
    STYLES: STYLES,
    STYLE_MAP: STYLE_MAP,
    renderBookmarkSvg: renderBookmarkSvg,
    createPageBookmarkEl: createPageBookmarkEl,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
