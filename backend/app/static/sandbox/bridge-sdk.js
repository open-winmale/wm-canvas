(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  var channelId = params.get('channelId') || '';
  var parentOrigin = params.get('parentOrigin') || '*';
  var rootEl = document.getElementById('wm-widget-root');

  var dataHandler = null;
  var resizeHandlers = [];
  var resizeSettleTimer = null;
  var mountedHash = null;
  var ctx = {
    params: {},
    data: {},
    theme: { mode: 'dark', tokens: {} },
    size: { width: window.innerWidth, height: window.innerHeight },
    meta: {}
  };
  var pendingRpc = {};
  var seq = 0;
  var bridgeStyle = document.createElement('style');
  bridgeStyle.textContent = [
    'html, body, #wm-widget-root { cursor: var(--wm-cursor, default); }',
    'body::after { content: ""; position: fixed; top: 0; left: 0; right: 0; height: 44px; pointer-events: none; background: transparent; border-bottom: 1px solid transparent; transition: background-color .15s, border-color .15s; z-index: 999; }',
    'body.wm-handle-hover::after { background: rgba(255,255,255,0.02); border-bottom-color: rgba(255,255,255,0.06); }',
    '::-webkit-scrollbar { width: 7px; height: 7px; }',
    '::-webkit-scrollbar-track { background: rgba(255,255,255,0.06); border-radius: 999px; margin: 3px 0; }',
    '::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.3); border-radius: 999px; border: 1px solid rgba(255,255,255,0.04); }',
    '::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.45); }',
    '::-webkit-scrollbar-thumb:active { background: rgba(255,255,255,0.55); }',
    '::-webkit-scrollbar-button { display: none; width: 0; height: 0; }',
    '::-webkit-scrollbar-corner { background: transparent; }',
  ].join('\n');
  document.head.appendChild(bridgeStyle);
  var headBaseCount = document.head.childNodes.length;
  var cleanups = [];
  var mountToken = 0;
  var failedToken = -1;

  function postToHost(msg) {
    msg.channelId = channelId;
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(msg, parentOrigin === '*' ? '*' : parentOrigin);
    }
  }

  function runCleanups() {
    for (var i = cleanups.length - 1; i >= 0; i--) {
      try { cleanups[i](); } catch (e) {}
    }
    cleanups = [];
    try {
      var nodes = rootEl.querySelectorAll('*');
      for (var j = 0; j < nodes.length; j++) {
        if (window.echarts) {
          try {
            var inst = window.echarts.getInstanceByDom(nodes[j]);
            if (inst) window.echarts.dispose(nodes[j]);
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  function clearMountedDom() {
    while (document.head.childNodes.length > headBaseCount) {
      document.head.removeChild(document.head.lastChild);
    }
    rootEl.innerHTML = '';
  }

  function buildPayloadCtx(incoming) {
    if (incoming) {
      if (incoming.params) ctx.params = Object.assign({}, incoming.params);
      if (incoming.data !== undefined) ctx.data = incoming.data;
      if (incoming.theme) ctx.theme = incoming.theme;
      if (incoming.meta) ctx.meta = incoming.meta;
    }
    ctx.size = { width: window.innerWidth, height: window.innerHeight };
    return ctx;
  }

  function callDataHandler() {
    if (typeof dataHandler !== 'function') return;
    try {
      dataHandler(ctx);
    } catch (err) {
      failedToken = mountToken;
      postToHost({ type: 'error', message: err && err.message ? err.message : String(err), stack: err && err.stack });
    }
  }

  function isRunnableScript(el) {
    var type = (el.getAttribute('type') || '').trim().toLowerCase();
    if (type === 'application/json' || type === 'application/widget+json' || type === 'text/template' || type === 'application/wm-manifest') {
      return false;
    }
    return true;
  }

  function mountCode(code, codeHash, incomingCtx, force) {
    var thisToken = ++mountToken;
    buildPayloadCtx(incomingCtx || {});
    if (!force && mountedHash === codeHash && dataHandler) {
      callDataHandler();
      postToHost({ type: 'ready' });
      return;
    }

    runCleanups();
    clearMountedDom();
    dataHandler = null;
    resizeHandlers = [];
    if (resizeSettleTimer) {
      clearTimeout(resizeSettleTimer);
      resizeSettleTimer = null;
    }

    try {
      var doc = new DOMParser().parseFromString(code || '', 'text/html');
      var scriptsToRun = [];

      doc.querySelectorAll('head style').forEach(function (st) {
        var clone = document.createElement('style');
        clone.textContent = st.textContent || '';
        document.head.appendChild(clone);
      });

      doc.querySelectorAll('head script').forEach(function (sc) {
        if (isRunnableScript(sc)) scriptsToRun.push(sc);
      });

      Array.prototype.slice.call(doc.body.childNodes).forEach(function (node) {
        if (node.nodeType === 1 && node.tagName === 'SCRIPT') {
          if (isRunnableScript(node)) scriptsToRun.push(node);
          return;
        }
        rootEl.appendChild(document.importNode(node, true));
      });

      mountedHash = codeHash;

      scriptsToRun.forEach(function (oldScript) {
        var s = document.createElement('script');
        for (var i = 0; i < oldScript.attributes.length; i++) {
          var attr = oldScript.attributes[i];
          if (attr.name !== 'type' || (attr.value || '').indexOf('text/javascript') >= 0) {
            try { s.setAttribute(attr.name, attr.value); } catch (e) {}
          }
        }
        if (oldScript.src) s.src = oldScript.src;
        else s.textContent = oldScript.textContent || '';
        document.body.appendChild(s);
        s.parentNode.removeChild(s);
      });

      callDataHandler();
      // 给浏览器一个事件循环窗口派发同步脚本异常；初始挂载出错则不发送 ready，让宿主显示错误面板
      setTimeout(function () {
        if (thisToken === mountToken && failedToken !== thisToken) postToHost({ type: 'ready' });
      }, 80);
    } catch (err) {
      failedToken = thisToken;
      postToHost({ type: 'error', message: err && err.message ? err.message : String(err), stack: err && err.stack });
    }
  }

  window.WmWidget = {
    onData: function (cb) {
      dataHandler = cb;
      if (mountedHash !== null) {
        callDataHandler();
      }
    },
    onResize: function (cb) {
      if (typeof cb !== 'function') return;
      resizeHandlers.push(cb);
      cb({ width: window.innerWidth, height: window.innerHeight }, ctx);
    },
    setParam: function (name, value) {
      ctx.params = Object.assign({}, ctx.params, { [name]: value });
      callDataHandler();
      postToHost({ type: 'setParam', key: name, value: value });
    },
    emit: function (eventName, payload) {
      postToHost({ type: 'event', name: eventName, payload: payload });
    },
    retryData: function () {
      postToHost({ type: 'retryData' });
    },
    query: function (querySpec) {
      var id = 'q_' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);
      return new Promise(function (resolve, reject) {
        pendingRpc[id] = { resolve: resolve, reject: reject };
        setTimeout(function () {
          if (pendingRpc[id]) {
            delete pendingRpc[id];
            reject(new Error('查询超时'));
          }
        }, 60000);
        postToHost({ type: 'query', requestId: id, query: querySpec });
      });
    },
    getContext: function () { return ctx; },
    onCleanup: function (fn) {
      if (typeof fn === 'function') cleanups.push(fn);
    },
    reportError: function (message, stack) {
      postToHost({ type: 'error', message: String(message || '未知错误'), stack: stack || null });
    }
  };

  window.addEventListener('error', function (ev) {
    if (ev && ev.message) {
      failedToken = mountToken;
      postToHost({ type: 'error', message: ev.message, stack: ev.error && ev.error.stack });
    }
  });

  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev.reason;
    postToHost({ type: 'error', message: r && r.message ? r.message : String(r), stack: r && r.stack });
  });

  var bridgeDrag = null;
  var wmPickerActive = false;
  var dragRafPending = false;
  var pendingDragMsg = null;
  var INTERACTIVE_SEL = 'button, a, input, select, textarea, [role="menu"], [data-no-drag]';
  var DEFAULT_HANDLE_HEIGHT = 44;

  function dragHandleHeight() {
    var v = Number(window.WM_DRAG_HEIGHT) ||
      Number(document.documentElement.getAttribute('data-wm-drag-height')) ||
      Number(document.body && document.body.getAttribute('data-wm-drag-height'));
    if (v && isFinite(v) && v > 0 && v <= 200) return v;
    return DEFAULT_HANDLE_HEIGHT;
  }

  function isInteractiveTarget(el) {
    return !!(el && el.closest && el.closest(INTERACTIVE_SEL));
  }

  function isHandlePoint(el, clientY) {
    if (el && el.closest && el.closest('[data-wm-drag-handle]')) return true;
    return clientY <= dragHandleHeight();
  }

  function setCursorMode(mode) {
    if (!document.body) return;
    if (mode) document.body.style.setProperty('--wm-cursor', mode);
    else document.body.style.removeProperty('--wm-cursor');
  }

  function flushDragMsg() {
    dragRafPending = false;
    if (pendingDragMsg) {
      var m = pendingDragMsg;
      pendingDragMsg = null;
      postToHost(m);
    }
  }

  function scheduleDragMove(msg) {
    pendingDragMsg = msg;
    if (!dragRafPending) {
      dragRafPending = true;
      requestAnimationFrame(flushDragMsg);
    }
  }

  window.addEventListener('mousedown', function (ev) {
    if (wmPickerActive) return;
    if (ev.button !== 0) return;
    var target = ev.target;
    if (isInteractiveTarget(target)) return;
    if (!isHandlePoint(target, ev.clientY)) return;
    bridgeDrag = {
      startX: ev.clientX,
      startY: ev.clientY,
      startScreenX: ev.screenX,
      startScreenY: ev.screenY,
      lastScreenX: ev.screenX,
      lastScreenY: ev.screenY,
      active: false
    };
    postToHost({ type: 'bridgeDrag', phase: 'start', startX: ev.clientX, startY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY });
  }, true);

  window.addEventListener('mousemove', function (ev) {
    if (wmPickerActive) return;
    if (!bridgeDrag) {
      var t = ev.target;
      if (isInteractiveTarget(t)) {
        setCursorMode('');
        if (document.body) document.body.classList.remove('wm-handle-hover');
      } else if (isHandlePoint(t, ev.clientY)) {
        setCursorMode('grab');
        if (document.body) document.body.classList.add('wm-handle-hover');
      } else {
        setCursorMode('default');
        if (document.body) document.body.classList.remove('wm-handle-hover');
      }
      return;
    }
    bridgeDrag.lastScreenX = ev.screenX;
    bridgeDrag.lastScreenY = ev.screenY;
    var dx = ev.screenX - bridgeDrag.startScreenX;
    var dy = ev.screenY - bridgeDrag.startScreenY;
    if (!bridgeDrag.active) {
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      bridgeDrag.active = true;
      document.body.style.userSelect = 'none';
      setCursorMode('grabbing');
    }
    scheduleDragMove({
      type: 'bridgeDrag',
      phase: 'move',
      startX: bridgeDrag.startX,
      startY: bridgeDrag.startY,
      screenX: ev.screenX,
      screenY: ev.screenY,
      dx: dx,
      dy: dy
    });
  }, true);

  function finishBridgeDrag(screenX, screenY) {
    if (wmPickerActive) { bridgeDrag = null; return; }
    if (!bridgeDrag) return;
    var wasActive = bridgeDrag.active;
    var lastScreenX = typeof screenX === 'number' ? screenX : bridgeDrag.lastScreenX;
    var lastScreenY = typeof screenY === 'number' ? screenY : bridgeDrag.lastScreenY;
    bridgeDrag = null;
    document.body.style.userSelect = '';
    setCursorMode('');
    if (document.body) document.body.classList.remove('wm-handle-hover');
    if (pendingDragMsg) flushDragMsg();
    postToHost({
      type: 'bridgeDrag',
      phase: wasActive ? 'end' : 'cancel',
      screenX: lastScreenX,
      screenY: lastScreenY
    });
  }

  document.addEventListener('mouseleave', function () {
    if (!bridgeDrag) {
      setCursorMode('');
      if (document.body) document.body.classList.remove('wm-handle-hover');
    }
  });

  window.addEventListener('mouseup', function (ev) {
    finishBridgeDrag(ev.screenX, ev.screenY);
  }, true);

  window.addEventListener('blur', function () {
    finishBridgeDrag();
  });

  var rafPending = false;
  function resizeEChartsInstances() {
    if (!window.echarts || !rootEl) return;
    var nodes = rootEl.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) {
      try {
        var inst = window.echarts.getInstanceByDom(nodes[i]);
        if (inst) inst.resize();
      } catch (e) {}
    }
  }

  window.addEventListener('resize', function () {
    ctx.size = { width: window.innerWidth, height: window.innerHeight };
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(function () {
        rafPending = false;
        ctx.size = { width: window.innerWidth, height: window.innerHeight };
        for (var i = 0; i < resizeHandlers.length; i++) {
          try { resizeHandlers[i](ctx.size, ctx); } catch (e) {}
        }
        resizeEChartsInstances();
      });
    }
    if (resizeSettleTimer) clearTimeout(resizeSettleTimer);
    resizeSettleTimer = setTimeout(function () {
      resizeSettleTimer = null;
      callDataHandler();
    }, 150);
  });

  var wmPickerLastX = 0;
  var wmPickerLastY = 0;
  var wmPickerRaf = 0;
  var wmPickerHoverEl = null;
  var wmPickerChildStack = [];
  var wmPickerHandleSeq = 1;
  var wmPickerIdToEl = {};
  var wmPickerElToId = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;

  function wmGetHandle(el) {
    if (!el) return 0;
    if (wmPickerElToId && wmPickerElToId.has(el)) return wmPickerElToId.get(el);
    var id = wmPickerHandleSeq++;
    wmPickerIdToEl[id] = el;
    if (wmPickerElToId) wmPickerElToId.set(el, id);
    if (wmPickerHandleSeq > 5000) {
      for (var k in wmPickerIdToEl) {
        if (Number(k) < wmPickerHandleSeq - 2500) delete wmPickerIdToEl[k];
      }
    }
    return id;
  }

  function wmGetByHandle(h) {
    if (h === 'root') return rootEl || document.body;
    return wmPickerIdToEl[h] || null;
  }

  function wmCssEscape(v) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(v);
    return String(v).replace(/[^a-zA-Z0-9_-]/g, function (ch) { return '\\' + ch; });
  }

  function wmShortSelector(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'html') return 'html';
    var tid = el.getAttribute('data-testid');
    if (tid) return tag + '[data-testid="' + tid + '"]';
    var cls = [];
    if (el.classList) {
      for (var i = 0; i < el.classList.length && cls.length < 3; i++) {
        if (el.classList[i]) cls.push('.' + wmCssEscape(el.classList[i]));
      }
    }
    return tag + cls.join('');
  }

  function wmSiblingInfo(el) {
    var p = el.parentElement;
    if (!p) return { index: 1, total: 1 };
    var same = [];
    for (var i = 0; i < p.children.length; i++) {
      if (p.children[i].tagName === el.tagName) same.push(p.children[i]);
    }
    return { index: same.indexOf(el) + 1, total: same.length };
  }

  function wmCssSelector(el) {
    if (el === document.documentElement) return 'html';
    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 8) {
      var tag = cur.tagName.toLowerCase();
      if (tag === 'html') { parts.unshift('html'); break; }
      var seg = tag;
      var id = cur.getAttribute('id') || '';
      if (id && id.length <= 60) {
        var idSel = '#' + wmCssEscape(id);
        try {
          if (document.querySelectorAll(idSel).length === 1) { parts.unshift(tag + idSel); break; }
        } catch (e) {}
      }
      var tid = cur.getAttribute('data-testid');
      if (tid && tid.length <= 80) {
        seg += '[data-testid="' + tid.replace(/"/g, '\\"') + '"]';
      } else if (cur.classList) {
        var cs = [];
        for (var j = 0; j < cur.classList.length && cs.length < 2; j++) {
          if (cur.classList[j] && cur.classList[j].length < 40) cs.push('.' + wmCssEscape(cur.classList[j]));
        }
        seg += cs.join('');
      }
      parts.unshift(seg);
      try {
        var probe = parts.join(' > ');
        var m = document.querySelectorAll(probe);
        if (m.length === 1 && m[0] === el) return probe;
      } catch (e2) {}
      var sib = wmSiblingInfo(cur);
      if (sib.total > 1) parts[0] = parts[0] + ':nth-of-type(' + sib.index + ')';
      cur = cur.parentElement;
      depth++;
      if (cur && cur.tagName.toLowerCase() === 'body') { parts.unshift('body'); break; }
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function wmXPath(el) {
    var segs = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      var tag = cur.tagName.toLowerCase();
      var sib = wmSiblingInfo(cur);
      segs.unshift(sib.total > 1 ? tag + '[' + sib.index + ']' : tag);
      cur = cur.parentElement;
      depth++;
      if (cur && cur.tagName.toLowerCase() === 'html') { segs.unshift('html'); break; }
    }
    return '/' + segs.join('/');
  }

  function wmRound2(n) { return Math.round(n * 100) / 100; }

  function wmDescribeElement(el) {
    var r = el.getBoundingClientRect();
    var tag = el.tagName.toLowerCase();
    var dataAttrs = {};
    var count = 0;
    for (var i = 0; i < el.attributes.length && count < 20; i++) {
      var a = el.attributes[i];
      if (a.name.indexOf('data-') === 0) {
        dataAttrs[a.name] = a.value.length > 120 ? a.value.slice(0, 120) + '…' : a.value;
        count++;
      }
    }
    var cls = [];
    if (el.classList) {
      for (var c = 0; c < el.classList.length && cls.length < 40; c++) {
        if (el.classList[c]) cls.push(el.classList[c]);
      }
    }
    var text = (tag === 'svg' || tag === 'canvas' || tag === 'path' || tag === 'img') ? '' : (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    var info = {
      tagName: tag,
      id: el.getAttribute('id') || '',
      classes: cls,
      role: el.getAttribute('role') || '',
      type: el.getAttribute('type') || '',
      text: text,
      disabled: 'disabled' in el ? !!el.disabled : false,
      dataAttrs: dataAttrs,
      rect: { x: wmRound2(r.left), y: wmRound2(r.top), width: wmRound2(r.width), height: wmRound2(r.height) },
      cssSelector: wmCssSelector(el),
      shortSelector: wmShortSelector(el),
      xpath: wmXPath(el),
      insideIframe: true
    };
    if ('value' in el && typeof el.value === 'string' && el.value) info.value = el.value.slice(0, 120);
    return info;
  }

  function wmResolvePickTarget(el) {
    if (!el || el.nodeType !== 1) return el;
    var tag = el.tagName.toLowerCase();
    var svgParts = { path: 1, g: 1, rect: 1, circle: 1, line: 1, polyline: 1, polygon: 1, ellipse: 1, use: 1, defs: 1, clippath: 1, tspan: 1 };
    if (tag === 'svg' || svgParts[tag]) {
      var interactive = el.closest('button, a, [role="button"], [role="menuitem"], input, select, textarea, label');
      if (interactive) return interactive;
    }
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) {
      var p = el.parentElement;
      if (p) {
        var pr = p.getBoundingClientRect();
        if (pr.width >= 4 && pr.height >= 4) return p;
      }
    }
    return el;
  }

  function wmPostHover(el) {
    if (!el) return;
    wmPickerHoverEl = el;
    postToHost({ type: 'wmPickerHover', handle: wmGetHandle(el), info: wmDescribeElement(el) });
  }

  function wmSetPickerCursor(on) {
    bridgeDrag = null;
    if (document.body) document.body.classList.remove('wm-handle-hover');
    var tagId = 'wm-picker-cursor-style';
    var exist = document.getElementById(tagId);
    if (on) {
      if (!exist && document.head) {
        exist = document.createElement('style');
        exist.id = tagId;
        exist.textContent = '*, *::before, *::after { cursor: crosshair !important; }';
        document.head.appendChild(exist);
      }
    } else if (exist && exist.parentNode) {
      exist.parentNode.removeChild(exist);
    }
  }

  function wmHandleArrow(dir) {
    if (!wmPickerHoverEl) {
      var init = document.elementFromPoint(wmPickerLastX, wmPickerLastY) || rootEl;
      wmPickerChildStack = [];
      wmPostHover(init);
      return;
    }
    var el = wmPickerHoverEl;
    if (dir === 'up') {
      if (el && el.parentElement && el !== document.body && el !== document.documentElement && el !== rootEl) {
        wmPickerChildStack.push(el);
        wmPostHover(el.parentElement);
      } else {
        postToHost({ type: 'wmPickerCrossOut' });
      }
      return;
    }
    for (var i = wmPickerChildStack.length - 1; i >= 0; i--) {
      var cand = wmPickerChildStack[i];
      if (cand && cand.parentElement === el) {
        wmPickerChildStack.length = i;
        wmPostHover(cand);
        return;
      }
    }
    var child = el.firstElementChild;
    while (child && (child.tagName === 'SCRIPT' || child.tagName === 'STYLE')) child = child.nextElementSibling;
    if (child) {
      wmPickerChildStack = [];
      wmPostHover(child);
    }
  }

  window.addEventListener('mousemove', function (ev) {
    if (!wmPickerActive) return;
    wmPickerLastX = ev.clientX;
    wmPickerLastY = ev.clientY;
    if (wmPickerRaf) return;
    wmPickerRaf = requestAnimationFrame(function () {
      wmPickerRaf = 0;
      if (!wmPickerActive) return;
      var el = document.elementFromPoint(wmPickerLastX, wmPickerLastY);
      if (!el) return;
      el = wmResolvePickTarget(el);
      if (el !== wmPickerHoverEl) wmPickerChildStack = [];
      wmPostHover(el);
    });
  }, true);

  var wmBlockEvents = ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'click', 'dblclick', 'contextmenu'];
  for (var wbi = 0; wbi < wmBlockEvents.length; wbi++) {
    window.addEventListener(wmBlockEvents[wbi], (function (type) {
      return function (ev) {
        if (!wmPickerActive) return;
        if (ev.cancelable !== false) ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        if (type === 'click' && ev.button === 0) {
          var rawEl = (ev.target && ev.target.nodeType === 1) ? ev.target : (wmPickerHoverEl || document.elementFromPoint(wmPickerLastX, wmPickerLastY));
          var el = rawEl ? wmResolvePickTarget(rawEl) : null;
          if (el) {
            wmPostHover(el);
            postToHost({ type: 'wmPickerPick', handle: wmGetHandle(el), info: wmDescribeElement(el) });
          }
        }
      };
    })(wmBlockEvents[wbi]), true);
  }

  window.addEventListener('keydown', function (ev) {
    if (!wmPickerActive) return;
    var key = ev.key;
    if (key === 'Escape' || key === 'ArrowUp' || key === 'ArrowDown' || key === 'Enter') {
      if (ev.cancelable !== false) ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      if (key === 'Escape') postToHost({ type: 'wmPickerEscape' });
      else if (key === 'ArrowUp') wmHandleArrow('up');
      else if (key === 'ArrowDown') wmHandleArrow('down');
      else if (key === 'Enter' && wmPickerHoverEl) {
        postToHost({ type: 'wmPickerPick', handle: wmGetHandle(wmPickerHoverEl), info: wmDescribeElement(wmPickerHoverEl), viaKeyboard: true });
      }
    }
  }, true);

  document.addEventListener('mouseleave', function () {
    if (!wmPickerActive) return;
    postToHost({ type: 'wmPickerLeave' });
  });

  function wmHandlePickerCommand(msg) {
    var action = msg.action;
    if (action === 'start') {
      wmPickerActive = true;
      wmPickerChildStack = [];
      wmPickerHoverEl = null;
      wmSetPickerCursor(true);
      postToHost({ type: 'wmPickerAck' });
    } else if (action === 'stop') {
      wmPickerActive = false;
      wmPickerChildStack = [];
      wmPickerHoverEl = null;
      wmSetPickerCursor(false);
    } else if (action === 'inspectAt' && wmPickerActive) {
      wmPickerLastX = Number(msg.x) || 0;
      wmPickerLastY = Number(msg.y) || 0;
      var el = document.elementFromPoint(wmPickerLastX, wmPickerLastY);
      if (el) {
        el = wmResolvePickTarget(el);
        wmPickerChildStack = [];
        wmPostHover(el);
      }
    } else if ((action === 'arrowUp' || action === 'arrowDown') && wmPickerActive) {
      wmHandleArrow(action === 'arrowUp' ? 'up' : 'down');

    }
  }

  window.addEventListener('message', function (event) {
    if (parentOrigin !== '*' && event.origin !== parentOrigin) return;
    var msg = event.data;
    if (!msg || msg.channelId !== channelId) return;

    if (msg.type === 'wmPicker') {
      wmHandlePickerCommand(msg);
    } else if (msg.type === 'init') {
      buildPayloadCtx(msg.payload && msg.payload.ctx);
      mountCode(msg.payload && msg.payload.code, msg.payload && msg.payload.codeHash, msg.payload && msg.payload.ctx, !!(msg.payload && msg.payload.force));
    } else if (msg.type === 'update') {
      buildPayloadCtx(msg.payload && msg.payload.ctx);
      callDataHandler();
    } else if (msg.type === 'rpcResult') {
      var entry = pendingRpc[msg.requestId];
      if (entry) {
        delete pendingRpc[msg.requestId];
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || '查询失败'));
      }
    } else if (msg.type === 'ping') {
      postToHost({ type: 'pong' });
    }
  });

  postToHost({ type: 'bridgeReady' });
})();
