// ==UserScript==
// @name         Anime Grabber — Animevost (шаг 3, диапазон серий)
// @match        *://animevost.org/*
// @match        *://*.animevost.org/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      *
// ==/UserScript==


(function () {
  'use strict';

  const VOICE = 'AnimeVost';
  const PARALLEL_EPISODES = 3; // для 1080p лучше поставить 2 (файлы большие, всё лежит в памяти браузера)

  const log = (...a) => console.log('[AGV]', ...a);
  const isTop = window.top === window.self;
  const safe = t => String(t || '').replace(/[\\/:*?"<>|]/g, '').trim();

  // ---------- Все окна: ловим подписанные ссылки плеера и отправляем в главное окно ----------
  function report(url) {
    if (isTop) onSeen(url);
    else { try { window.top.postMessage({ type: 'AGV_SEEN', url }, '*'); } catch (e) {} }
  }

  window.addEventListener('message', e => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'AGV_URL') report(d.url);
    else if (d.type === 'AGV_SEEN' && isTop) onSeen(d.url);
  });

  const hook = '(' + function () {
    const post = u => { try { window.postMessage({ type: 'AGV_URL', url: u }, '*'); } catch (e) {} };
    const test = u => /\.mp4\?md5=/.test(u);
    const oo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) { try { if (test(String(u))) post(String(u)); } catch (e) {} return oo.apply(this, arguments); };
    const of = window.fetch;
    window.fetch = function (i) {
      try { const u = String(typeof i === 'string' ? i : i.url); if (test(u)) post(u); } catch (e) {}
      return of.apply(this, arguments);
    };
  } + ')();';
  const s = document.createElement('script');
  s.textContent = hook;
  document.documentElement.appendChild(s);
  s.remove();

  setInterval(() => {
    document.querySelectorAll('video').forEach(v => {
      const u = v.currentSrc || v.src;
      if (u && /^https?:/.test(u) && /\.mp4\?md5=/.test(u)) report(u);
    });
  }, 1500);

  if (!isTop) return; // дальше — только главное окно страницы

  // ---------- Что видел плеер: id серии -> {fhd:[], hd:[], std:[]} ----------
  const seen = {};
  let lastSeenId = '';

  function onSeen(raw) {
    const url = raw.replace(/&wsn=[^&]*/, '');
    const idm = url.match(/\/(\d+)\.mp4/);
    if (!idm) return;
    const id = idm[1];
    const qm = url.match(/\/(\d{3,4})\/\d+\.mp4/);
    const q = qm ? (qm[1] === '1080' ? 'fhd' : qm[1] === '720' ? 'hd' : 'std') : 'std';
    seen[id] = seen[id] || { fhd: [], hd: [], std: [] };
    if (seen[id][q].includes(url)) return;
    seen[id][q].push(url);
    lastSeenId = id;
    log('плеер открыл серию', id, q);
    refreshQuality();
  }

  // ---------- Страница: название, сезон, список серий ----------
  const idm = location.pathname.match(/\/(\d+)-[^/]*\.html/);
  if (!idm) return; // не страница аниме
  const animeId = idm[1];

  function rawTitle() {
    const h = document.querySelector('.shortstoryHead h1, .shortstoryHead, h1');
    return (h ? h.innerText : document.title) || '';
  }
  function cleanTitle() {
    return rawTitle().replace(/\[.*?\]/g, '').replace(/смотреть онлайн.*/i, '').split('/')[0].trim();
  }
  function detectSeason() {
    const raw = rawTitle();
    const m = raw.match(/(\d+)\s*(?:сезон|season)/i) || raw.match(/(?:сезон|season)\s*(\d+)/i) || raw.match(/(\d+)(?:st|nd|rd|th)\s*season/i);
    return m ? parseInt(m[1], 10) : 0;
  }

  let eps = null; // номер серии -> {id, hd, std, name}

  function loadPlaylist() {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: 'https://api.animevost.org/v1/playlist',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        data: 'id=' + animeId,
        onload: r => {
          try {
            const arr = JSON.parse(r.responseText);
            const map = {};
            arr.forEach(it => {
              const dm = String(it.name || '').match(/\d+/);
              const im = String(it.hd || it.std || '').match(/\/(\d+)\.mp4/);
              if (dm && im) map[parseInt(dm[0], 10)] = { id: im[1], hd: it.hd, std: it.std, name: it.name };
            });
            if (!Object.keys(map).length) throw new Error('список серий пустой');
            resolve(map);
          } catch (e) { reject(e); }
        },
        onerror: () => reject(new Error('ошибка сети'))
      });
    });
  }

  // ---------- Скачивание ----------
  function getBlob(url, onProgress) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, responseType: 'blob',
        headers: { Referer: location.origin + '/' },
        onprogress: p => onProgress(p.loaded, p.total),
        onload: r => r.status < 400 ? resolve(r.response) : reject(new Error('HTTP ' + r.status)),
        onerror: () => reject(new Error('Сетевая ошибка')),
        ontimeout: () => reject(new Error('Таймаут'))
      });
    });
  }

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
  }

  function buildName(ep) {
    const season = parseInt(seasonInp.value, 10) || 1;
    return `${safe(cleanTitle()) || 'Anime'} S${season} Ep${ep} [${VOICE}]`;
  }
  const histKey = ep => 'done::' + buildName(ep);

  // Какие ссылки пробовать для серии и в каком реальном качестве
  function urlsFor(entry, quality) {
    const s = seen[entry.id] || {};
    let q = quality;
    if (q === 'fhd' && !(s.fhd && s.fhd.length)) q = 'hd'; // 1080p есть только если плеер её открывал
    let urls = [];
    if (q === 'fhd') urls = s.fhd.slice();
    else if (q === 'hd') urls = [entry.hd].concat(s.hd || []);
    else urls = [entry.std].concat(s.std || []);
    const out = [];
    urls.filter(Boolean).forEach(u => {
      out.push(u);
      if (u.startsWith('http:')) out.push(u.replace('http:', 'https:'));
    });
    return { q, urls: out };
  }

  // ---------- Меню ----------
  let box, qSel, fromInp, toInp, seasonInp, btn, statusDiv, totalLbl;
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

  function refreshQuality() {
    if (!qSel) return;
    const cur = qSel.value || 'hd';
    const opts = [];
    if (lastSeenId && seen[lastSeenId] && seen[lastSeenId].fhd.length) opts.push(['fhd', '1080p (только открытая серия)']);
    opts.push(['hd', '720p']);
    opts.push(['std', '480p']);
    qSel.innerHTML = '';
    opts.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; qSel.appendChild(o); });
    qSel.value = opts.some(o => o[0] === cur) ? cur : 'hd';
  }

  async function downloadEpisode(ep, quality, notes) {
    const entry = eps[ep];
    const { q, urls } = urlsFor(entry, quality);
    if (q !== quality) notes.push(ep);
    let blob = null, lastErr = null;
    for (const url of urls) {
      try {
        blob = await getBlob(url, (l, t) => {
          setStatus(ep, t ? `Серия ${ep}: ${Math.round(l / t * 100)}% (${Math.round(l / 1048576)} МБ)` : `Серия ${ep}: ${Math.round(l / 1048576)} МБ`);
        });
        if (blob.size < 1000000) throw new Error('слишком маленький файл (' + blob.size + ' байт)');
        break;
      } catch (e) { lastErr = e; blob = null; log('ссылка не подошла:', url.slice(0, 70), e.message); }
    }
    if (!blob) throw lastErr || new Error('нет доступных ссылок');
    setStatus(ep, `Серия ${ep}: сохраняю...`);
    saveBlob(blob, buildName(ep) + '.mp4');
    GM_setValue(histKey(ep), Date.now());
  }

  async function onClick() {
    if (busy) return;
    if (!eps) {
      try { eps = await loadPlaylist(); }
      catch (e) { alert('Не удалось получить список серий: ' + e.message); return; }
    }
    const from = parseInt(fromInp.value, 10), to = parseInt(toInp.value, 10);
    if (!(from >= 1) || !(to >= from)) { alert('Проверьте номера серий: «с» должно быть не больше «по».'); return; }

    let list = [];
    const missing = [];
    for (let ep = from; ep <= to; ep++) (eps[ep] ? list : missing).push(ep);
    if (!list.length) { alert('В списке сайта нет серий из этого диапазона. Всего серий: ' + Object.keys(eps).length); return; }

    const already = list.filter(ep => GM_getValue(histKey(ep)));
    if (already.length) {
      const redo = confirm('Серии ' + already.join(', ') + ' уже скачаны раньше.\n\nOK — скачать их заново\nОтмена — пропустить их');
      if (!redo) list = list.filter(ep => !already.includes(ep));
    }
    if (!list.length) { alert('Все выбранные серии уже скачаны.'); return; }

    busy = true; btn.disabled = true;
    const quality = qSel.value;
    const queue = list.slice();
    const total = list.length;
    let finished = 0;
    const failed = [];
    const notes = [];
    const updateBtn = () => { btn.textContent = `Качаю: ${finished}/${total}`; };
    updateBtn();

    async function worker() {
      while (queue.length) {
        const ep = queue.shift();
        try { await downloadEpisode(ep, quality, notes); }
        catch (e) { console.error('[AGV]', e); failed.push(ep + ' (' + e.message + ')'); }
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
    if (notes.length) msg += '\n\n1080p недоступно для серий ' + notes.sort((a, b) => a - b).join(', ') + ' — скачано 720p.';
    if (missing.length) msg += '\n\nТакой серии нет на сайте, пропущены: ' + missing.join(', ');
    alert(msg);
  }

  function build() {
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;flex-direction:column;align-items:center;gap:4px;font:13px sans-serif';

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;align-items:center;background:rgba(0,0,0,.75);padding:6px;border-radius:8px;color:#fff';

    const inp = (v, w) => { const i = document.createElement('input'); i.type = 'number'; i.min = 1; i.value = v; i.style.cssText = 'width:' + (w || 52) + 'px;padding:5px;border-radius:6px;border:0'; return i; };
    const lbl = t => { const x = document.createElement('span'); x.textContent = t; return x; };

    qSel = document.createElement('select');
    qSel.style.cssText = 'padding:6px;border-radius:6px';
    fromInp = inp(1);
    toInp = inp(1);
    totalLbl = lbl('');
    seasonInp = inp(detectSeason() || 1, 44);
    seasonInp.title = 'номер сезона для имени файла';
    btn = document.createElement('button');
    btn.textContent = '⬇ Скачать';
    btn.style.cssText = 'padding:8px 12px;background:#e53935;color:#fff;border:0;border-radius:6px;cursor:pointer';
    btn.onclick = onClick;

    statusDiv = document.createElement('div');
    statusDiv.style.cssText = 'display:none;background:rgba(0,0,0,.75);color:#fff;padding:5px 9px;border-radius:6px;font-size:12px;white-space:pre';

    row.append(qSel, lbl('с'), fromInp, lbl('по'), toInp, totalLbl, lbl('сезон'), seasonInp, btn);
    box.append(row, statusDiv);
    document.body.appendChild(box);
    refreshQuality();

    loadPlaylist().then(m => {
      eps = m;
      const n = Math.max.apply(null, Object.keys(m).map(Number));
      toInp.value = n;
      totalLbl.textContent = '(из ' + n + ')';
      log('серий в списке сайта:', n);
    }).catch(e => log('список серий не получен:', e.message));
  }

  if (document.body) build(); else window.addEventListener('DOMContentLoaded', build);
})();
