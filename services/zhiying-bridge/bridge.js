/* 织影 × Photoshop 桥接注入脚本（由本地反代自动注入到网页，无需修改站点源码） */
(function () {
  if (window.__ZY_PS_BRIDGE__) return;
  window.__ZY_PS_BRIDGE__ = true;

  var PS_PATH = '/__ps';
  var state = { panelOnline: false, menuOpen: false, sending: 0 };

  /* ---------------- UI ---------------- */
  var css = '\
  .zyps-fab{position:fixed;right:14px;bottom:14px;width:46px;height:46px;border-radius:14px;\
    background:#0b1220;color:#fff;border:1px solid rgba(255,255,255,.22);box-shadow:0 8px 24px rgba(0,0,0,.35);\
    display:flex;align-items:center;justify-content:center;font:600 13px/1 -apple-system,"Segoe UI",sans-serif;\
    cursor:pointer;z-index:2147483000;user-select:none;transition:transform .15s,background .15s;letter-spacing:.5px}\
  .zyps-fab:hover{transform:translateY(-2px);background:#1a2740}\
  .zyps-dot{position:absolute;right:6px;top:6px;width:7px;height:7px;border-radius:50%;background:#f43f5e}\
  .zyps-dot.on{background:#22c55e}\
  .zyps-menu{position:fixed;right:14px;bottom:70px;width:232px;background:#0b1220;border:1px solid rgba(255,255,255,.18);\
    border-radius:14px;box-shadow:0 16px 40px rgba(0,0,0,.45);padding:6px;z-index:2147483001;display:none;\
    font:400 12px/1.5 -apple-system,"Segoe UI",sans-serif;color:#e2e8f0}\
  .zyps-menu.show{display:block}\
  .zyps-menu .zyps-hd{padding:8px 10px 6px;color:#94a3b8;font-size:11px}\
  .zyps-item{padding:9px 10px;border-radius:9px;cursor:pointer;display:flex;align-items:center;gap:8px}\
  .zyps-item:hover{background:rgba(255,255,255,.08)}\
  .zyps-item.off{opacity:.45;cursor:not-allowed}\
  .zyps-send{position:fixed;z-index:2147483002;height:26px;padding:0 10px;border-radius:8px;border:0;\
    background:#0b1220;color:#fff;font:600 11px/26px -apple-system,"Segoe UI",sans-serif;cursor:pointer;\
    box-shadow:0 6px 18px rgba(0,0,0,.35);display:none}\
  .zyps-send.show{display:block}\
  .zyps-send:disabled{opacity:.6}\
  .zyps-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:rgba(11,18,32,.95);\
    color:#fff;padding:9px 16px;border-radius:10px;font:400 12px/1.4 -apple-system,"Segoe UI",sans-serif;\
    z-index:2147483003;opacity:0;transition:opacity .2s;pointer-events:none;max-width:70vw}\
  ';
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  var fab = document.createElement('div');
  fab.className = 'zyps-fab';
  fab.title = 'Photoshop 桥接';
  fab.innerHTML = 'PS<div class="zyps-dot"></div>';
  document.body.appendChild(fab);

  var menu = document.createElement('div');
  menu.className = 'zyps-menu';
  menu.innerHTML = '\
    <div class="zyps-hd">织影 × Photoshop</div>\
    <div class="zyps-item" data-act="status">连接状态：检测中…</div>\
    <div class="zyps-item" data-act="export">把 PS 当前画布送进页面</div>\
    <div class="zyps-item" data-act="help">使用说明</div>\
  ';
  document.body.appendChild(menu);

  var sendBtn = document.createElement('button');
  sendBtn.className = 'zyps-send';
  sendBtn.textContent = '→ PS';
  document.body.appendChild(sendBtn);

  var toastEl = document.createElement('div');
  toastEl.className = 'zyps-toast';
  document.body.appendChild(toastEl);

  var toastTimer = null;
  function toast(msg, ms) {
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; }, ms || 2600);
  }

  /* ---------------- 通信 ---------------- */
  function post(pathName, payload) {
    return fetch(PS_PATH + pathName, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload || {})
    }).then(function (r) { return r.json(); });
  }

  function getJson(pathName) {
    return fetch(PS_PATH + pathName, { cache: 'no-store' }).then(function (r) { return r.json(); });
  }

  function pollResult(id, cb, deadline) {
    deadline = deadline || Date.now() + 30000;
    function tick() {
      getJson('/result?id=' + encodeURIComponent(id)).then(function (r) {
        if (r && r.pending) {
          if (Date.now() > deadline) return cb({ ok: false, msg: 'PS 无响应（面板未打开或插件未加载）' });
          setTimeout(tick, 500);
          return;
        }
        cb(r || { ok: false, msg: '未知结果' });
      }).catch(function (e) { cb({ ok: false, msg: e.message }); });
    }
    tick();
  }

  function refreshStatus() {
    var item = menu.querySelector('[data-act="status"]');
    getJson('/health').then(function (h) {
      state.panelOnline = !!h.panelOnline;
      fab.querySelector('.zyps-dot').classList.toggle('on', state.panelOnline);
      item.textContent = state.panelOnline
        ? '连接状态：面板已就绪，图可直接进 PS'
        : '连接状态：PS 面板未打开';
    }).catch(function () {
      state.panelOnline = false;
      fab.querySelector('.zyps-dot').classList.remove('on');
      item.textContent = '连接状态：本地反代服务未运行';
    });
  }
  refreshStatus();
  setInterval(refreshStatus, 4000);

  /* ---------------- 悬停图片 → 发送 ---------------- */
  var curSrc = null;
  var curName = null;
  var lastMove = 0;

  function findImage(el) {
    var depth = 0;
    while (el && depth < 6) {
      if (el.tagName === 'IMG' && el.naturalWidth > 80 && el.naturalHeight > 80) return el;
      var bg = '';
      try { bg = getComputedStyle(el).backgroundImage || ''; } catch (e) {}
      if (bg && bg !== 'none' && bg.indexOf('url(') === 0) {
        var w = el.getBoundingClientRect();
        if (w.width > 80 && w.height > 80) return el;
      }
      el = el.parentElement;
      depth++;
    }
    return null;
  }

  function bgUrl(el) {
    try {
      var bg = getComputedStyle(el).backgroundImage || '';
      var m = /url\(["']?(.*?)["']?\)/.exec(bg);
      return m ? m[1] : null;
    } catch (e) { return null; }
  }

  function isOurEl(t) {
    return t === sendBtn || t === fab || t === menu || (t && t.closest && (t.closest('.zyps-menu') || t.closest('.zyps-fab') || t.closest('.zyps-toast')));
  }

  document.addEventListener('mousemove', function (e) {
    if (isOurEl(e.target)) return;
    var now = Date.now();
    if (now - lastMove < 40) return;
    lastMove = now;

    var el = document.elementFromPoint(e.clientX, e.clientY);
    var img = el ? findImage(el) : null;
    if (!img) { sendBtn.classList.remove('show'); curSrc = null; curName = null; return; }

    var src = img.tagName === 'IMG' ? (img.currentSrc || img.src) : bgUrl(img);
    if (!src) { sendBtn.classList.remove('show'); return; }
    curSrc = src;
    var guess = '';
    try { guess = decodeURIComponent(String(src).split('/').pop().split('?')[0]); } catch (err) { guess = 'image.png'; }
    curName = guess || 'image.png';

    sendBtn.classList.add('show');
    var bw = 60;
    var x = Math.min(e.clientX + 16, window.innerWidth - bw - 8);
    var y = Math.min(e.clientY + 16, window.innerHeight - 34);
    sendBtn.style.left = x + 'px';
    sendBtn.style.top = y + 'px';
  });

  sendBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!curSrc) return;
    if (!state.panelOnline) toast('PS 面板未打开：在 PS 里打开「织影桥」面板后再发');
    sendImage(curSrc, curName);
  });

  function sendImage(src, name) {
    sendBtn.disabled = true;
    sendBtn.textContent = '…';
    var payload;
    var finish = function (p) {
      post('/place', p).then(function (r) {
        if (!r.ok) { toast('发送失败：' + (r.error || '未知')); resetBtn(); return; }
        toast('已发送到 PS，等待置入…', 1800);
        pollResult(r.id, function (res) {
          toast(res.ok ? ('已置入 PS：' + (res.msg || '完成')) : ('置入失败：' + (res.msg || '')));
          resetBtn();
        });
      }).catch(function (e) { toast('发送失败：' + e.message); resetBtn(); });
      function resetBtn() { sendBtn.disabled = false; sendBtn.textContent = '→ PS'; }
    };

    if (/^(data:|blob:)/.test(src)) {
      // 本地对象 → 画成 PNG 再发
      var im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = im.naturalWidth; c.height = im.naturalHeight;
          c.getContext('2d').drawImage(im, 0, 0);
          finish({ dataUrl: c.toDataURL('image/png'), name: name || 'image.png' });
        } catch (e) {
          toast('该图无法读取（跨域或已被清理）');
          sendBtn.disabled = false; sendBtn.textContent = '→ PS';
        }
      };
      im.onerror = function () { toast('图片读取失败'); sendBtn.disabled = false; sendBtn.textContent = '→ PS'; };
      im.src = src;
    } else {
      finish({ url: src, name: name });
    }
  }

  /* ---------------- 菜单 ---------------- */
  fab.addEventListener('click', function (ev) {
    ev.stopPropagation();
    state.menuOpen = !state.menuOpen;
    menu.classList.toggle('show', state.menuOpen);
    if (state.menuOpen) refreshStatus();
  });

  document.addEventListener('click', function (ev) {
    if (state.menuOpen && !isOurEl(ev.target)) {
      state.menuOpen = false;
      menu.classList.remove('show');
    }
  }, true);

  menu.addEventListener('click', function (ev) {
    var item = ev.target.closest('.zyps-item');
    if (!item) return;
    var act = item.getAttribute('data-act');
    if (act === 'status') { refreshStatus(); return; }
    if (act === 'help') {
      toast('悬停任意图片 → 点「→ PS」即可置入当前文档；面板需在 PS 中打开', 4200);
      return;
    }
    if (act === 'export') { exportDocToPage(); }
  });

  function exportDocToPage() {
    if (!state.panelOnline) { toast('PS 面板未打开，无法读取画布'); return; }
    toast('正在从 PS 读取当前画布…', 4000);
    post('/request', { type: 'exportDoc' }).then(function (r) {
      if (!r.ok) { toast('请求失败：' + (r.error || '')); return; }
      pollResult(r.id, function (res) {
        if (!res.ok || !res.url) { toast('读取失败：' + (res.msg || 'PS 未返回图片')); return; }
        fetch(res.url).then(function (x) { return x.blob(); }).then(function (blob) {
          var input = document.querySelector('input[type="file"]');
          if (!input) { toast('页面里没找到上传入口，已复制图片地址'); return; }
          var file = new File([blob], 'ps-doc-' + Date.now() + '.png', { type: 'image/png' });
          var dt = new DataTransfer();
          dt.items.add(file);
          input.files = dt.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          toast('已把 PS 当前画布送进页面');
        }).catch(function (e) { toast('图片读取失败：' + e.message); });
      });
    });
  }

  /* ---------------- PS 画布 → 页面「素材」口 ---------------- */
  var lastFeedId = null;

  function inputScore(input) {
    var score = 0;
    var accept = String(input.getAttribute('accept') || '').toLowerCase();
    if (accept.indexOf('image') >= 0) score += 3;
    if (accept.indexOf('video') >= 0) score -= 3;
    var rect = input.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) score += 1;
    var p = input.parentElement, depth = 0;
    while (p && depth < 7) {
      var t = String(p.textContent || '');
      if (t.indexOf('素材') >= 0) { score += 6; break; }
      if (t.indexOf('上传') >= 0) score += 2;
      p = p.parentElement; depth++;
    }
    return score;
  }

  function bestFileInput() {
    var list = document.querySelectorAll('input[type="file"]');
    var best = null, bestScore = 0;
    for (var i = 0; i < list.length; i++) {
      var s = inputScore(list[i]);
      if (s > bestScore) { bestScore = s; best = list[i]; }
    }
    return best;
  }

  function dropZone() {
    var z = document.querySelector('.ant-upload-drag');
    if (z) return z;
    var nodes = document.querySelectorAll('div');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var t = String(el.textContent || '').replace(/\s/g, '');
      if (t.indexOf('素材') >= 0 && t.length < 24) {
        var r = el.getBoundingClientRect();
        if (r.width > 80 && r.height > 60) return el;
      }
    }
    return null;
  }

  function injectFile(file) {
    var input = bestFileInput();
    if (input) {
      try {
        var dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return 'input';
      } catch (e) {}
    }
    var zone = dropZone();
    if (zone) {
      try {
        var dt2 = new DataTransfer();
        dt2.items.add(file);
        ['dragenter', 'dragover', 'drop'].forEach(function (t) {
          zone.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt2 }));
        });
        return 'drop';
      } catch (e) {}
    }
    try {
      var dt3 = new DataTransfer();
      dt3.items.add(file);
      var ev = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', { value: dt3 });
      if (document.activeElement) document.activeElement.dispatchEvent(ev);
      document.body.dispatchEvent(ev);
      return 'paste';
    } catch (e) {}
    return null;
  }

  function pullFeed() {
    return getJson('/feed').then(function (r) {
      var f = r && r.feed;
      if (!f || !f.id || f.id === lastFeedId) return;
      lastFeedId = f.id;
      toast('正在把 PS 画布放进素材…', 4000);
      fetch(f.url).then(function (x) { return x.blob(); }).then(function (blob) {
        var name = f.name || ('ps-canvas-' + Date.now() + '.png');
        var file = new File([blob], name, { type: blob.type || 'image/png' });
        var how = injectFile(file);
        if (how === 'input') toast('已把 PS 画布放进素材口');
        else if (how === 'drop') toast('已把 PS 画布拖进素材区');
        else if (how === 'paste') toast('已把 PS 画布粘贴进页面');
        else toast('没找到素材上传入口，请手动拖入', 4200);
      }).catch(function (e) { toast('读取 PS 画布失败：' + e.message); });
    }).catch(function () {});
  }
  pullFeed();
  setInterval(pullFeed, 2500);

  window.ZYBridge = {
    sendUrl: function (url, name) { sendImage(url, name || 'image.png'); },
    status: refreshStatus,
    exportDoc: exportDocToPage,
    injectFile: injectFile,
    pullFeed: pullFeed
  };
})();
