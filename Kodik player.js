// ==UserScript==
// @name         Anime Grabber — Kodik (шаг 7, качество в имени)
// @match        *://animesss.com/*
// @match        *://old.yummyani.me/*
// @match        *://yummyani.me/*
// @match        *://kodikplayer.com/*
// @match        *://kodik.info/*
// @match        *://kodik.biz/*
// @match        *://kodik.cc/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  const PARALLEL_EPISODES = 3;   // сколько серий качать одновременно
  const PARALLEL_SEGMENTS = 3;   // сколько кусочков качать одновременно в каждой серии
  const ADD_VOICE_TO_NAME = true; // добавлять озвучку в имя файла

  const log = (...a) => console.log('[AnimeGrabber]', ...a);
  const isTop = window.top === window.self;
  const isKodik = /^(.+\.)?(kodikplayer\.com|kodik\.info|kodik\.biz|kodik\.cc)$/.test(location.hostname);
  const urlQ = new URLSearchParams(location.search);
  const isHidden = urlQ.get('ag_hidden') === '1';
  const hiddenId = urlQ.get('ag_id') || '';

  let pageTitle = '';
  let voice = '';
  let reqSeq = 0;
  const pending = {};
  const jobs = {};

  // ---------- Страница сайта: название и скрытые копии плеера ----------
  function forward(msg) {
    document.querySelectorAll('iframe').forEach(f => {
      try { f.contentWindow.postMessage(msg, '*'); } catch (e) {}
    });
  }

  function cleanTitle() {
    const h1 = document.querySelector('h1');
    let t = h1 ? h1.innerText : document.title;
    return t
      .replace(/смотреть.*$/i, '')
      .replace(/[—–-]\s*$/, '')
      .replace(/^\(\d+\)\s*/, '')
      .split(' / ')[0]
      .replace(/\s+аниме\s*$/i, '')
      .trim();
  }

  function openHidden(d, requester) {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:320px;height:180px;border:0;opacity:0.02;pointer-events:none;z-index:1';
    f.allow = 'autoplay; encrypted-media';
    const timer = setTimeout(() => { f.remove(); delete jobs[d.id]; }, 90000);
    jobs[d.id] = { requester, frame: f, timer };
    log('открываю скрытую копию для серии', d.ep);
    f.src = d.url;
    document.body.appendChild(f);
  }

  function finishJob(d) {
    const j = jobs[d.id];
    if (!j) return;
    clearTimeout(j.timer);
    j.frame.remove();
    delete jobs[d.id];
    try { j.requester.postMessage({ type: 'AG_LINKS_RESULT', id: d.id, links: d.links }, '*'); } catch (e) {}
  }

  let ftorBody = '';
  let ftorUrl = '';

  window.addEventListener('message', e => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    switch (d.type) {
      case 'AG_REQ':
        if (isTop) forward({ type: 'AG_META', title: cleanTitle() });
        break;
      case 'AG_META':
        pageTitle = d.title || '';
        forward(d);
        break;
      case 'AG_OPEN':
        if (isTop) openHidden(d, e.source);
        break;
      case 'AG_LINKS':
        if (isTop) finishJob(d);
        break;
      case 'AG_LINKS_RESULT': {
        const p = pending[d.id];
        if (p) { clearTimeout(p.timer); delete pending[d.id]; p.resolve(d.links); }
        break;
      }
      case 'AG_BODY':
        if (isKodik && !isHidden) { ftorBody = d.body || ''; ftorUrl = d.url || ''; }
        break;
      case 'AG_TR':
        if (isKodik && !isHidden) { voice = d.title || ''; log('озвучка:', voice); }
        break;
      case 'AG_RAW':
        if (isKodik) onPlayerResponse(d.text);
        break;
    }
  });

  if (!isKodik) return; // дальше — только внутри плеера Kodik

  // ---------- Перехват запроса и ответа плеера ----------
  const hook = '(' + function () {
    console.log('[AG-page] hook installed');
    const post = m => { try { window.postMessage(m, '*'); } catch (e) {} };
    const oo = XMLHttpRequest.prototype.open;
    const os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) {
      this._agu = String(u);
      this.addEventListener('load', () => {
        try { const t = this.responseText; if (t && t.includes('"links"')) post({ type: 'AG_RAW', text: t }); } catch (e) {}
      });
      return oo.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (b) {
      try { if (this._agu && this._agu.includes('ftor')) post({ type: 'AG_BODY', url: this._agu, body: String(b) }); } catch (e) {}
      return os.apply(this, arguments);
    };
    const of = window.fetch;
    window.fetch = function () {
      const p = of.apply(this, arguments);
      try { p.then(r => r.clone().text().then(t => { if (t.includes('"links"')) post({ type: 'AG_RAW', text: t }); })); } catch (e) {}
      return p;
    };
    let n = 0;
    const iv = setInterval(() => {
      try {
        const t = window.translationTitle;
        if (t) { post({ type: 'AG_TR', title: String(t) }); clearInterval(iv); }
      } catch (e) {}
      if (++n > 20) clearInterval(iv);
    }, 1000);
  } + ')();';
  const s = document.createElement('script');
  s.textContent = hook;
  document.documentElement.appendChild(s);
  s.remove();

  // ---------- Расшифровка ссылок ----------
  function decodeSrc(src) {
    for (let shift = 0; shift < 26; shift++) {
      const rot = src.replace(/[a-zA-Z]/g, c => {
        const base = c <= 'Z' ? 65 : 97;
        return String.fromCharCode((c.charCodeAt(0) - base + shift) % 26 + base);
      });
      try {
        const url = atob(rot + '='.repeat((4 - rot.length % 4) % 4));
        if (/^(https?:)?\/\/.+/.test(url)) return url.startsWith('//') ? 'https:' + url : url;
      } catch (e) {}
    }
    return null;
  }

  function parseLinks(data) {
    const res = {};
    for (const [q, arr] of Object.entries((data && data.links) || {})) {
      const u = arr && arr[0] && decodeSrc(arr[0].src);
      if (u) res[q] = u;
    }
    if (!Object.keys(res).length) throw new Error('в ответе нет ссылок');
    return res;
  }

  let links = {};
  let hiddenSent = false;
  function onPlayerResponse(text) {
    let res;
    try { res = parseLinks(JSON.parse(text)); } catch (e) { return; }
    links = res;
    log('ссылки получены:', Object.keys(res), isHidden ? '(скрытая копия)' : '');
    if (isHidden) {
      if (hiddenSent) return;
      hiddenSent = true;
      try { window.parent.postMessage({ type: 'AG_LINKS', id: hiddenId, links: res }, '*'); } catch (e) {}
    } else {
      refreshSelect();
    }
  }

  // ---------- Скрытая копия (запасной способ) ----------
  if (isHidden) {
    let tries = 0;
    const iv = setInterval(() => {
      if (++tries > 40 || hiddenSent) { clearInterval(iv); return; }
      try {
        const v = document.querySelector('video');
        if (v) { v.muted = true; v.play().catch(() => {}); }
        const b = document.querySelector('.play_button, .fp-play, .vjs-big-play-button, .plyr__control--overlaid, [class*="big-play"], [class*="play_button"]');
        if (b) b.click();
      } catch (e) {}
    }, 1500);
    return;
  }

  // ---------- Прямой запрос ссылок серии ----------
  let epMapCache = null;

  function readOptions(root) {
    const m = {};
    root.querySelectorAll('option[data-id][data-hash]').forEach(o => {
      const t = o.getAttribute('data-title') || '';
      const n = parseInt(o.value, 10);
      if (/сери|episode|эпизод/i.test(t) && n > 0) m[n] = { id: o.getAttribute('data-id'), hash: o.getAttribute('data-hash') };
    });
    return m;
  }

  async function getEpisodeMap() {
    if (epMapCache) return epMapCache;
    let m = readOptions(document);
    if (!Object.keys(m).length) {
      try {
        const u = new URL(location.href);
        ['only_episode', 'only_season', 'start_from', 'skip_button', 'hide_resume_button'].forEach(k => u.searchParams.delete(k));
        if (ftorBody && !u.searchParams.get('d')) {
          const b = new URLSearchParams(ftorBody);
          ['d', 'd_sign', 'pd', 'pd_sign', 'ref', 'ref_sign'].forEach(k => { if (b.get(k)) u.searchParams.set(k, b.get(k)); });
        }
        const html = await (await fetch(u.href, { credentials: 'include' })).text();
        m = readOptions(new DOMParser().parseFromString(html, 'text/html'));
      } catch (e) { log('список серий не получен:', e.message); }
    }
    log('список серий:', Object.keys(m).join(',') || 'не найден');
    if (Object.keys(m).length) epMapCache = m;
    return Object.keys(m).length ? m : null;
  }

  async function directLinks(info) {
    if (!ftorBody) throw new Error('нет образца запроса — нажмите Play в плеере');
    const p = new URLSearchParams(ftorBody);
    p.set('id', info.id);
    p.set('hash', info.hash);
    const r = await fetch(new URL(ftorUrl || '/ftor', location.href).href, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: p.toString()
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return parseLinks(JSON.parse(await r.text()));
  }

  function hiddenLinks(ep) {
    return new Promise((resolve, reject) => {
      const id = Date.now() + '-' + (++reqSeq);
      const u = new URL(location.href);
      u.searchParams.set('episode', ep);
      u.searchParams.set('ag_hidden', '1');
      u.searchParams.set('ag_id', id);
      u.searchParams.delete('start_from');
      u.searchParams.delete('skip_button');
      const timer = setTimeout(() => {
        delete pending[id];
        reject(new Error('скрытая копия плеера не ответила за 60 секунд (возможно, такой серии нет)'));
      }, 60000);
      pending[id] = { resolve, reject, timer };
      try { window.top.postMessage({ type: 'AG_OPEN', id, ep, url: u.href }, '*'); }
      catch (e) { clearTimeout(timer); delete pending[id]; reject(e); }
    });
  }

  async function getLinksForEpisode(ep) {
    const map = await getEpisodeMap();
    if (map && map[ep]) {
      try { return await directLinks(map[ep]); }
      catch (e) { log('прямой запрос серии ' + ep + ' не удался:', e.message, '— пробую скрытую копию'); }
    } else {
      log('серия ' + ep + ' не найдена в списке плеера — пробую скрытую копию');
    }
    return await hiddenLinks(ep);
  }

  // ---------- Скачивание ----------
  function gm(url, type) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, responseType: type || 'text',
        onload: r => r.status < 400 ? resolve(r.response) : reject(new Error('HTTP ' + r.status)),
        onerror: () => reject(new Error('Сетевая ошибка')),
        ontimeout: () => reject(new Error('Таймаут'))
      });
    });
  }

  async function getSegments(m3u8Url) {
    let text = await gm(m3u8Url);
    let base = m3u8Url;
    if (text.includes('#EXT-X-STREAM-INF')) {
      const variants = text.split('\n').filter(l => l.trim() && !l.startsWith('#'));
      base = new URL(variants[variants.length - 1].trim(), m3u8Url).href;
      text = await gm(base);
    }
    if (/#EXT-X-KEY:.*METHOD=AES/.test(text)) throw new Error('Видео зашифровано (AES) — пока не поддерживается');
    const segs = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
      .map(l => new URL(l, base).href);
    if (!segs.length) throw new Error('В плейлисте нет сегментов');
    return segs;
  }

  async function downloadAll(urls, onProgress) {
    const out = new Array(urls.length);
    let next = 0, done = 0;
    async function worker() {
      while (next < urls.length) {
        const i = next++;
        for (let attempt = 0; ; attempt++) {
          try { out[i] = await gm(urls[i], 'arraybuffer'); break; }
          catch (e) { if (attempt >= 2) throw e; }
        }
        onProgress(++done, urls.length);
      }
    }
    const workers = [];
    for (let i = 0; i < PARALLEL_SEGMENTS; i++) workers.push(worker());
    await Promise.all(workers);
    return out;
  }

  function saveBlob(parts, mime, name) {
    const blob = new Blob(parts, { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
  }

  function currentEpisode() {
    return parseInt(urlQ.get('episode') || '1', 10) || 1;
  }

  const safe = t => String(t || '').replace(/[\\/:*?"<>|]/g, '').trim();

  function baseName(ep) {
    const season = urlQ.get('season') || '1';
    const title = safe(pageTitle) || 'Anime';
    const v = ADD_VOICE_TO_NAME && safe(voice) ? ` [${safe(voice)}]` : '';
    return `${title} S${season} Ep${ep}${v}`;
  }

  const histKey = ep => 'done::' + baseName(ep);

  // возвращает ключ качества (например "720"), а не ссылку
  function pickQuality(l, wanted) {
    if (l[wanted]) return wanted;
    const keys = Object.keys(l).map(Number).sort((a, b) => b - a);
    const lower = keys.find(k => k <= Number(wanted));
    return String(lower || keys[0]);
  }

  // ---------- Меню ----------
  let sel, btn, epFrom, epTo, statusDiv;
  let busy = false;
  const statuses = {};

  function renderStatus() {
    const lines = Object.keys(statuses).sort((a, b) => a - b).map(ep => statuses[ep]);
    statusDiv.textContent = lines.join('\n');
    statusDiv.style.display = lines.length ? 'block' : 'none';
  }
  function setStatus(ep, text) {
    if (text == null) delete statuses[ep]; else statuses[ep] = text;
    renderStatus();
  }

  function refreshSelect() {
    if (!sel) return;
    sel.innerHTML = '';
    Object.keys(links).sort((a, b) => b - a).forEach(q => {
      const o = document.createElement('option');
      o.value = q; o.textContent = q + 'p';
      sel.appendChild(o);
    });
  }

  async function downloadEpisode(ep, wantedQuality) {
    let l;
    if (ep === currentEpisode() && Object.keys(links).length) {
      l = links;
    } else {
      setStatus(ep, `Серия ${ep}: ищу ссылку...`);
      l = await getLinksForEpisode(ep);
    }
    const qKey = pickQuality(l, wantedQuality);
    const segs = await getSegments(l[qKey]);
    const bufs = await downloadAll(segs, (d, n) => setStatus(ep, `Серия ${ep}: ${d}/${n} (${Math.round(d / n * 100)}%)`));
    setStatus(ep, `Серия ${ep}: сохраняю...`);
    const total = bufs.reduce((sum, b) => sum + (b ? b.byteLength : 0), 0);
    if (total < 500000) throw new Error('получился пустой файл (' + total + ' байт)');
    saveBlob(bufs.filter(Boolean), 'video/mp2t', baseName(ep) + ' ' + qKey + 'p.ts');
    if (pageTitle) GM_setValue(histKey(ep), Date.now());
  }

  async function onClick() {
    if (busy) return;
    if (!Object.keys(links).length) { alert('Ссылки ещё не получены. Нажмите Play в плеере и попробуйте снова.'); return; }
    const from = parseInt(epFrom.value, 10), to = parseInt(epTo.value, 10);
    if (!(from >= 1) || !(to >= from)) { alert('Проверьте номера серий: «с» должно быть не больше «по».'); return; }

    try { window.top.postMessage({ type: 'AG_REQ' }, '*'); } catch (e) {}
    await new Promise(r => setTimeout(r, 700));

    let list = [];
    for (let ep = from; ep <= to; ep++) list.push(ep);

    const map = await getEpisodeMap();
    const missing = [];
    if (map) {
      const have = list.filter(ep => map[ep]);
      list.filter(ep => !map[ep]).forEach(ep => missing.push(ep));
      list = have;
      if (!list.length) {
        alert('В плеере нет серий из этого диапазона. Всего серий: ' + Object.keys(map).length);
        return;
      }
    }

    const already = list.filter(ep => pageTitle && GM_getValue(histKey(ep)));
    if (already.length) {
      const redo = confirm('Серии ' + already.join(', ') + ' уже скачаны раньше.\n\nOK — скачать их заново\nОтмена — пропустить их');
      if (!redo) list = list.filter(ep => !already.includes(ep));
    }
    if (!list.length) { alert('Все выбранные серии уже скачаны.'); return; }

    busy = true; btn.disabled = true;
    const q = sel.value;
    const queue = list.slice();
    const total = list.length;
    let finished = 0;
    const failed = [];
    const skipped = [];
    const updateBtn = () => { btn.textContent = `Качаю: ${finished}/${total}`; };
    updateBtn();

    async function worker() {
      while (queue.length) {
        const ep = queue.shift();
        try { await downloadEpisode(ep, q); }
        catch (e) {
          console.error('[AnimeGrabber]', e);
          failed.push(ep + ' (' + e.message + ')');
          if (!map) {
            for (let i = queue.length - 1; i >= 0; i--) {
              if (queue[i] > ep) { skipped.push(queue[i]); queue.splice(i, 1); finished++; }
            }
          }
        }
        setStatus(ep, null);
        finished++; updateBtn();
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(PARALLEL_EPISODES, total); i++) workers.push(worker());
    await Promise.all(workers);

    busy = false; btn.disabled = false;
    btn.textContent = '⬇ Скачать';
    let msg = failed.length ? 'Готово, но с ошибками:\n' + failed.join('\n') : 'Все серии скачаны ✔';
    if (missing.length) msg += '\n\nТакой серии нет в плеере, пропущены: ' + missing.join(', ');
    if (skipped.length) msg += '\n\nПосле неудачи пропущены более поздние: ' + skipped.sort((a, b) => a - b).join(', ');
    alert(msg);
  }

  window.addEventListener('DOMContentLoaded', () => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;flex-direction:column;align-items:center;gap:4px;font:13px sans-serif';

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;align-items:center;background:rgba(0,0,0,.65);padding:6px;border-radius:8px;color:#fff';

    const inp = v => { const i = document.createElement('input'); i.type = 'number'; i.min = 1; i.value = v; i.style.cssText = 'width:52px;padding:5px;border-radius:6px;border:0'; return i; };
    const lbl = t => { const x = document.createElement('span'); x.textContent = t; return x; };

    sel = document.createElement('select');
    sel.style.cssText = 'padding:6px;border-radius:6px';
    epFrom = inp(currentEpisode());
    epTo = inp(currentEpisode());
    btn = document.createElement('button');
    btn.textContent = '⬇ Скачать';
    btn.style.cssText = 'padding:8px 12px;background:#e53935;color:#fff;border:0;border-radius:6px;cursor:pointer';
    btn.onclick = onClick;

    statusDiv = document.createElement('div');
    statusDiv.style.cssText = 'display:none;background:rgba(0,0,0,.65);color:#fff;padding:5px 9px;border-radius:6px;font-size:12px;white-space:pre';

    row.append(sel, lbl('с'), epFrom, lbl('по'), epTo, btn);
    box.append(row, statusDiv);
    document.body.appendChild(box);
    refreshSelect();
  });
})();
