// ==UserScript==
// @name         OP/ED Skipper (test v10)
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @connect      api.aniskip.com
// @connect      api.jikan.moe
// @connect      shikimori.one
// @connect      graphql.anilist.co
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  const ANIME_HOSTS = ['dreamerscast', 'animevost', 'anistar', 'animesss'];
  const MIN_DURATION = 300; // секунд; короче — считаем рекламой/превью
  const SKIP_BACK = 1;      // прыгаем на (конец интервала − SKIP_BACK) секунд
  const SEARCH_TIMEOUT = 6000;
  const DEAD_FOR = 60000;   // сколько не трогаем сервис после отказа
  const NET_RETRY = 30000;  // повтор поиска MAL ID после сбоя сети
  const SKIP_RETRY = 20000; // повтор запроса к AniSkip после сбоя

  const isTop = window.top === window;
  if (isTop && !ANIME_HOSTS.some(h => location.hostname.includes(h))) return;

  const log = (...a) => console.log('[OPED-skip]', isTop ? 'top' : location.hostname, ...a);
  const isCyr = (s) => /[а-яё]/i.test(s);

  const trace = [];
  const note = (s) => { trace.push(s); if (trace.length > 40) trace.shift(); log(s); };

  // запрос с таймаутом; при ошибке сети/таймауте возвращает null
  const getJson = (url, opts = {}) => new Promise((resolve) => {
    const ms = opts.timeout || 10000;
    const short = url.length > 70 ? url.slice(0, 70) + '…' : url;
    let done = false;
    const fin = (v, why) => {
      if (done) return;
      done = true;
      if (why) note(`${short} → ${why}`);
      resolve(v);
    };
    setTimeout(() => fin(null, 'таймаут'), ms);
    try {
      GM_xmlhttpRequest({
        method: opts.method || 'GET', url, timeout: ms,
        headers: opts.headers, data: opts.body,
        onload: (r) => {
          try { fin(JSON.parse(r.responseText), r.status !== 200 ? `HTTP ${r.status}` : null); }
          catch { fin(null, `HTTP ${r.status}, не JSON`); }
        },
        onerror: () => fin(null, 'ошибка сети'),
        ontimeout: () => fin(null, 'таймаут'),
        onabort: () => fin(null, 'прервано'),
      });
    } catch (e) { fin(null, 'исключение: ' + e.message); }
  });

  // ---------- поиск MAL ID ----------
  const dead = {}; // сервис -> до какого времени пропускаем

  async function searchOne(name, q, url, opts, pick) {
    if ((dead[name] || 0) > Date.now()) return { id: null, failed: true };
    const s = await getJson(url, { ...opts, timeout: SEARCH_TIMEOUT });
    const r = s && pick(s);
    if (!r) {
      dead[name] = Date.now() + DEAD_FOR;
      note(`${name} «${q}» → нет ответа, пропускаю его на ${DEAD_FOR / 1000} с`);
      return { id: null, failed: true };
    }
    note(`${name} «${q}» → ${r.text || 'пусто'}`);
    return { id: r.id, failed: false };
  }

  const shikimori = (q) => searchOne('Shikimori', q,
    `https://shikimori.one/api/animes?search=${encodeURIComponent(q)}&limit=3`, {},
    s => Array.isArray(s)
      ? { id: s[0]?.id || null, text: s.map(x => `${x.name} (${x.id})`).join('; ') } // id на Shikimori = MAL ID
      : null);

  const jikan = (q) => searchOne('Jikan', q,
    `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=3`, {},
    s => Array.isArray(s.data)
      ? { id: s.data[0]?.mal_id || null, text: s.data.map(x => `${x.title} (${x.mal_id})`).join('; ') }
      : null);

  const anilist = (q) => searchOne('AniList', q, 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query: 'query($s:String){Page(perPage:3){media(search:$s,type:ANIME){idMal title{romaji}}}}',
      variables: { s: q },
    }),
  }, s => {
    const l = s?.data?.Page?.media;
    return Array.isArray(l)
      ? { id: l.find(m => m.idMal)?.idMal || null, text: l.map(x => `${x.title?.romaji} (${x.idMal})`).join('; ') }
      : null;
  });

  // ждём первый найденный id; если все ответили пусто/ошибкой — вернёт id:null
  function firstId(promises) {
    return new Promise((resolve) => {
      let left = promises.length, failed = 0;
      if (!left) return resolve({ id: null, failed: true });
      promises.forEach(p => p.then(r => {
        if (r.id) resolve(r);
        if (r.failed) failed++;
        if (--left === 0) resolve({ id: null, failed: failed === promises.length });
      }));
    });
  }

  const negUntil = new Map(); // запрос -> время, до которого не повторяем поиск
  async function lookupMal(info) {
    const base = [...(info.altTitles || []), info.title]
      .flatMap(t => [
        t,
        t.replace(/\s+аниме\s*$/i, ''),
        t.replace(/(\d+)(?:st|nd|rd|th)\s+season/i, 'Season $1'),
      ])
      .map(t => t.trim()).filter(Boolean);
    // латиница первой: по ней находит надёжнее
    const titles = [...new Set(base)].sort((a, b) => isCyr(a) - isCyr(b)).slice(0, 4);

    for (const t of titles) {
      let q = t;
      if (info.season > 1 && !/\d\s*$|season|сезон/i.test(q)) {
        q += isCyr(q) ? ` ${info.season}` : ` season ${info.season}`;
      }
      const ck = 'malc:' + q;
      const hit = GM_getValue(ck, null);
      if (hit) return hit;
      if ((negUntil.get(q) || 0) > Date.now()) continue;

      const engines = isCyr(q) ? [shikimori, jikan] : [jikan, anilist, shikimori];
      const words = q.split(/\s+/);
      const variants = words.length > 5 ? [q, words.slice(0, 4).join(' ')] : [q];

      let netFail = false;
      for (const v of variants) {
        const r = await firstId(engines.map(f => f(v)));
        if (r.id) { GM_setValue(ck, r.id); return r.id; }
        if (r.failed) { netFail = true; break; }
      }
      if (netFail) { // сеть/сервисы недоступны — не долбим, повторим позже
        negUntil.set(q, Date.now() + NET_RETRY);
        return null;
      }
      negUntil.set(q, Date.now() + 300000); // сервисы ответили, но ничего не нашли
    }
    return null;
  }

  // ---------- <video> и пропуск ----------
  function createSkipper(infoProvider, onStatus) {
    let video = null, intervals = [], lastKey = '', lastStatus = '';
    let started = false, busy = false, retryAt = 0;
    const bound = new WeakSet();

    const status = (t) => {
      if (t === lastStatus) return;
      lastStatus = t;
      log('статус:', t);
      onStatus && onStatus(t);
    };

    async function refresh() {
      if (busy || !video || !(video.duration > MIN_DURATION) || Date.now() < retryAt) return;
      busy = true;
      try {
        const info = await infoProvider();
        if (!info) return;
        if (!info.malId) {
          status(`MAL ID не найден для «${info.title}»`);
          retryAt = Date.now() + 5000;
          return;
        }
        const key = `${info.malId}:${info.episode}:${Math.round(video.duration)}`;
        if (key === lastKey) return;
        lastKey = key;
        intervals = [];
        const data = await getJson(
          `https://api.aniskip.com/v2/skip-times/${info.malId}/${info.episode}` +
          `?types[]=op&types[]=ed&types[]=mixed-op&types[]=mixed-ed&episodeLength=${Math.round(video.duration)}`,
          { timeout: 8000 }
        );
        if (lastKey !== key) return;
        if (data === null) {
          status(`AniSkip не ответил (mal ${info.malId}, серия ${info.episode})`);
          lastKey = '';
          retryAt = Date.now() + SKIP_RETRY;
          return;
        }
        if (!data.found) {
          status(`нет таймкодов в AniSkip (mal ${info.malId}, серия ${info.episode}, ${Math.round(video.duration)} с)`);
          return;
        }
        intervals = data.results
          .filter(r => ['op', 'ed', 'mixed-op', 'mixed-ed'].includes(r.skipType))
          .map(r => ({ type: r.skipType, start: r.interval.startTime, end: r.interval.endTime }));
        status('таймкоды: ' + intervals.map(i => `${i.type} ${Math.round(i.start)}–${Math.round(i.end)}`).join(', ') +
          ` (mal ${info.malId}, серия ${info.episode})`);
      } catch (e) {
        status('ошибка: ' + e.message);
      } finally { busy = false; }
    }

    function bind(v) {
      const pick = () => { if (v.duration > MIN_DURATION) video = v; refresh(); };
      if (!bound.has(v)) {
        bound.add(v);
        v.addEventListener('loadedmetadata', pick);
        v.addEventListener('durationchange', pick);
        v.addEventListener('timeupdate', () => {
          if (v !== video) return; // реклама и прочие ролики не трогаем
          for (const i of intervals) {
            const target = Math.max(i.end - SKIP_BACK, i.start + 1);
            if (v.currentTime >= i.start && v.currentTime < target - 0.3) {
              log('пропускаю', i.type, i.start, '→', target);
              v.currentTime = target;
              break;
            }
          }
        });
      }
      pick();
    }

    function start() {
      if (started) return;
      started = true;
      setInterval(() => {
        // пока основное видео найдено и живо, страницу на <video> не сканируем
        if (!(video && video.isConnected)) {
          video = null;
          document.querySelectorAll('video').forEach(bind);
        }
        refresh();
      }, 1500);
    }

    return { start, refresh };
  }

  // =====================================================
  // ОПРЕДЕЛЕНИЕ СЕРИИ ПО СТРАНИЦЕ (общее: страница и iframe)
  // =====================================================
  const NOISE = '[class*="pagina"],[class*="pager"],nav,footer';
  const EP_RE = /^(?:сери[яи]|эпизод|episode|ep\.?)?\s*(\d{1,4})\s*(?:сери[яи]|эп\.?|эпизод)?$/i;
  const EP_LABEL = /^(?:сери[яи]|эпизод|episode|ep\.?)\s*(\d{1,4})$|^(\d{1,4})\s*(?:сери[яи]|эп\.?|эпизод)$/i;
  const KW_RE = /сери|эпизод|episode|\bep\b/i;
  const ACTIVE_SEL = '[class*="active"],[class*="current"],[class*="cur"],[class*="selected"],[aria-selected="true"],[aria-current]';
  const TEXT_EL = 'li,p,div,span,dt,dd,td,th';
  const NUMATTR_SEL = '[numberseria]'; // anistar: нумерация с нуля

  const local = { clickEp: null };
  let epCache = { t: 0, v: null };

  const isVisible = (el) => el.getClientRects().length > 0;

  // номер серии из элемента плейлиста с атрибутом numberseria:
  // сначала берём подпись «Серия N» внутри, иначе numberseria + 1
  function epFromNumAttr(el) {
    const lab = (el.textContent || '').match(/сери[яи]\s*(\d{1,4})|(\d{1,4})\s*сери/i);
    if (lab) return { n: Number(lab[1] || lab[2]), how: 'numberseria-label' };
    const idx = parseInt(el.getAttribute('numberseria'), 10);
    return Number.isFinite(idx) ? { n: idx + 1, how: 'numberseria' } : null;
  }

  function detectByNumAttr() {
    const act = document.querySelector(
      `${NUMATTR_SEL}.active, ${NUMATTR_SEL}[class*="active"], ${NUMATTR_SEL}[class*="current"], ${NUMATTR_SEL}[aria-selected="true"]`);
    return act ? epFromNumAttr(act) : null;
  }

  // «подпись» внешнего вида элемента: фон (свой или ближайшего предка), цвет, прозрачность, жирность
  function styleSig(el) {
    let node = el, bg = '';
    for (let i = 0; i < 3 && node && node !== document.body; i++, node = node.parentElement) {
      const b = getComputedStyle(node).backgroundColor;
      if (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') { bg = b; break; }
    }
    const cs = getComputedStyle(el);
    const po = el.parentElement ? getComputedStyle(el.parentElement).opacity : '1';
    return [bg, cs.color, cs.opacity, po, cs.fontWeight].join('|');
  }

  // все видимые элементы-подписи вида «Серия 12» / «12 серия»
  function episodeLabels() {
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.firstElementChild || el.closest(NOISE)) continue;
      const t = el.textContent.trim().replace(/\s+/g, ' ');
      if (!t || t.length > 20) continue;
      const m = t.match(EP_LABEL);
      if (!m || !isVisible(el)) continue;
      out.push({ el, n: Number(m[1] || m[2]) });
    }
    return out;
  }

  // текущая серия = единственная, чей внешний вид отличается от остальных в списке
  function detectByHighlight() {
    const groups = new Map();
    for (const it of episodeLabels()) {
      const k = it.el.tagName + '.' + String(it.el.className).replace(/\d+/g, '#');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
    for (const [k, items] of groups) {
      if (new Set(items.map(i => i.n)).size < 3) continue;
      const sigs = items.map(i => styleSig(i.el));
      const cnt = {};
      sigs.forEach(s => { cnt[s] = (cnt[s] || 0) + 1; });
      const odd = items.filter((_, i) => cnt[sigs[i]] === 1);
      const common = Math.max(...Object.values(cnt));
      if (odd.length === 1 && common >= items.length * 0.6) {
        return { n: odd[0].n, how: `highlight ${k}` };
      }
    }
    return null;
  }

  function detectEpisodeRaw() {
    // 0) плейлист с атрибутом numberseria (anistar)
    const na = detectByNumAttr();
    if (na) return na;
    // 1) <select> с сериями
    for (const sel of document.querySelectorAll('select')) {
      const o = sel.selectedOptions?.[0];
      const hint = sel.className + ' ' + sel.id + ' ' + sel.name + ' ' + (o?.textContent || '');
      if (o && /сери|episode|epi|ep\b|эп/i.test(hint)) {
        const m = o.textContent.match(/\d+/);
        if (m) return { n: Number(m[0]), how: 'select#' + sel.id };
      }
    }
    // 2) активный элемент внутри плейлиста
    const containers = document.querySelectorAll(
      '[class*="epizode"],[class*="episode"],[class*="playlist"],[class*="series"],[class*="seria"],[id*="episode"],[id*="seri"],[id*="playlist"]');
    for (const c of containers) {
      if (c.closest(NOISE)) continue;
      for (const act of [c, ...c.querySelectorAll(ACTIVE_SEL)]) {
        if (act.closest(NOISE) || !act.matches(ACTIVE_SEL)) continue;
        const t = act.textContent.trim();
        const m = t.length < 40 && t.match(/\d+/);
        if (m) return { n: Number(m[0]), how: `playlist .${String(c.className).split(' ')[0]} › .${String(act.className).split(' ')[0]}` };
      }
    }
    // 3) любой «активный» элемент с текстом «Серия N»
    for (const el of document.querySelectorAll(ACTIVE_SEL)) {
      if (el.closest(NOISE)) continue;
      const t = el.textContent.trim();
      if (t.length > 30 || !KW_RE.test(t)) continue;
      const m = t.match(EP_RE);
      if (m) return { n: Number(m[1]), how: `active .${String(el.className).split(' ')[0]}` };
    }
    // 4) по внешнему виду: выделенная серия в списке
    const h = detectByHighlight();
    if (h) return h;
    // 5) последний клик по серии
    if (local.clickEp) return { n: local.clickEp, how: 'click' };
    // 6) URL
    const u = location.href.match(/[?&/_-](?:episode|epizode|ep|seriya|seria|series|серия)[-_/=]?(\d+)(?:\D|$)/i);
    if (u) return { n: Number(u[1]), how: 'url' };
    // 7) заголовок (без «Добавлена 16 серия» — это последняя вышедшая, а не текущая)
    const t = ((document.querySelector('h1')?.textContent || '') + ' ' + document.title)
      .replace(/добавлен\S*\s+\d+\s*сери\S*/ig, '');
    const m = t.match(/сери[яи]\s*(\d+)|(\d+)\s*сери/i);
    return m ? { n: Number(m[1] || m[2]), how: 'title' } : null;
  }

  function detectEpisode() {
    if (Date.now() - epCache.t < 800) return epCache.v;
    epCache = { t: Date.now(), v: detectEpisodeRaw() };
    return epCache.v;
  }

  // запоминаем, по какой серии кликнул пользователь
  document.addEventListener('click', (e) => {
    const ns = e.target.closest && e.target.closest(NUMATTR_SEL);
    if (ns) {
      const r = epFromNumAttr(ns);
      if (r) {
        local.clickEp = r.n;
        epCache.t = 0;
        log('клик по серии (numberseria):', r.n);
      }
      return;
    }
    let el = e.target;
    for (let i = 0; i < 6 && el && el !== document.body; i++, el = el.parentElement) {
      const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (t.length > 120 || /добавлен/i.test(t)) break;
      const m = t.match(/сери[яи]\s*(\d{1,4})|(\d{1,4})\s*сери/i);
      if (m) {
        local.clickEp = Number(m[1] || m[2]);
        epCache.t = 0;
        log('клик по серии:', local.clickEp);
        break;
      }
    }
  }, true);

  // =====================================================
  // ВЕРХНЯЯ СТРАНИЦА
  // =====================================================
  if (isTop) {
    const state = { kodikEp: null, kodikSeason: null, status: '(плеер пока ничего не сообщил)' };
    const pathKey = (n) => `${n}:${location.pathname}`;
    const malKey = (season) => pathKey('mal') + (season ? ':s' + season : '');

    function cleanTitle(raw) {
      raw = (raw || '').trim().replace(/\[.*?\]|\(.*?\)/g, '');
      raw = raw.replace(/\s*[-–—|:]\s*(dream\s?ers?\s?cast|anistar|animevost|animesss)[^]*$/i, '');
      raw = raw.replace(/\s*[-–—|,]?\s*(смотреть|watch)\b[^]*$/i, '');
      const parts = raw.split('/').map(s => s.trim()).filter(Boolean);
      return (parts[parts.length - 1] || raw).replace(/["«»]/g, '').trim();
    }
    const parseTitle = () => cleanTitle(document.querySelector('h1')?.textContent || document.title);

    // латинские названия из разметки: «Оригинальное название: …» и т.п.
    function labeledTitles() {
      const re = /^(?:оригинальн\S*|английск\S*|японск\S*|романдзи|альтернативн\S*|другие|original|english|japanese|romaji)[^:：]{0,25}[:：]\s*(.+)$/i;
      const labelOnly = /^(?:оригинальн\S*|английск\S*|японск\S*|романдзи|альтернативн\S*|original|english|japanese|romaji)[^:：]{0,25}[:：]?$/i;
      const out = [];
      for (const el of document.querySelectorAll(TEXT_EL)) {
        if (el.children.length > 3) continue;
        const t = el.textContent.trim().replace(/\s+/g, ' ');
        if (!t || t.length > 200) continue;
        const m = t.match(re);
        if (m) out.push(m[1]);
        else if (t.length < 40 && labelOnly.test(t)) {
          const nx = el.nextElementSibling?.textContent?.trim().replace(/\s+/g, ' ');
          if (nx && nx.length < 200) out.push(nx);
        }
        if (out.length >= 6) break;
      }
      return out.flatMap(s => s.split(/\s*[\/;|]\s*/)).map(cleanTitle).filter(s => s && !isCyr(s));
    }
    const altTitles = () => [...new Set([
      ...[...document.querySelectorAll('[itemprop="alternativeHeadline"],[itemprop="alternateName"]')]
        .map(e => cleanTitle(e.content || e.textContent)).filter(Boolean),
      ...labeledTitles(),
    ])];

    // лёгкая сводка: без тяжёлого разбора DOM
    function getInfo() {
      const manualEp = GM_getValue(pathKey('ep'), null);
      const manualSeason = GM_getValue(pathKey('season'), null);
      let episode, how;
      if (manualEp) { episode = manualEp; how = 'manual'; }
      else if (state.kodikEp) { episode = state.kodikEp; how = 'kodik'; }
      else {
        const d = detectEpisode();
        if (d) { episode = d.n; how = d.how; } else { episode = 1; how = 'default'; }
      }
      const season = manualSeason || state.kodikSeason || null;
      const seasonHow = manualSeason ? 'manual' : (state.kodikSeason ? 'kodik' : 'none');
      const malId = GM_getValue(malKey(season), null) || GM_getValue(malKey(null), null);
      return { title: parseTitle(), episode, how, season, seasonHow, malId };
    }

    // найденные ID держим в памяти: после находки поиск не запускается вовсе
    const malMemo = new Map();
    const inflight = new Map();
    async function resolveMal(info) {
      if (info.malId) return info.malId;
      const k = info.title + '|' + info.season;
      if (malMemo.has(k)) return malMemo.get(k);
      if (!inflight.has(k)) {
        inflight.set(k, (async () => {
          const id = await lookupMal({ ...info, altTitles: altTitles() }); // DOM разбираем только тут
          if (id) {
            malMemo.set(k, id);
            note(`MAL ID найден: ${id} — поиск остановлен`);
          }
          return id;
        })().catch(() => null).finally(() => inflight.delete(k)));
      }
      return inflight.get(k);
    }
    async function fullInfo() {
      const i = getInfo();
      i.malId = await resolveMal(i);
      return i;
    }

    // ----- окно с текстом -----
    function showText(text) {
      try { GM_setClipboard(text); } catch {}
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:fixed;inset:8%;z-index:2147483647;background:#222;padding:10px;border:2px solid #888;display:flex;flex-direction:column;gap:8px';
      const ta = document.createElement('textarea');
      ta.style.cssText = 'flex:1;width:100%;font:12px monospace;color:#000;background:#fff';
      ta.value = text;
      const btn = document.createElement('button');
      btn.textContent = 'Закрыть (чтобы скопировать: клик в текст → Ctrl+A → Ctrl+C)';
      btn.onclick = () => wrap.remove();
      wrap.append(btn, ta);
      document.body.append(wrap);
      ta.focus(); ta.select();
      return ta;
    }

    const askNum = (label, key, cur) => {
      const v = prompt(label + '\n(пусто = автоопределение)', cur ?? '');
      if (v === null) return;
      const n = parseInt(v, 10);
      GM_setValue(key, Number.isFinite(n) ? n : null);
      location.reload();
    };

    // ----- меню Tampermonkey -----
    GM_registerMenuCommand('Что определил скрипт?', () => {
      const render = (info, extra) =>
        JSON.stringify({ ...info, altTitles: altTitles(), статус_плеера: state.status }, null, 2) + extra;
      const ta = showText(render(getInfo(), '\n\n(проверяю MAL ID, до ~6 секунд…)'));
      fullInfo()
        .then(info => { ta.value = render(info, '\n\nЛОГ ЗАПРОСОВ:\n' + (trace.join('\n') || '(пусто — ID взят из кэша или задан вручную)')); })
        .catch(e => { ta.value += '\nОшибка: ' + e.message; });
    });
    GM_registerMenuCommand('Задать серию вручную', () => askNum('Номер серии:', pathKey('ep'), getInfo().episode));
    GM_registerMenuCommand('Задать сезон вручную', () => askNum('Номер сезона:', pathKey('season'), getInfo().season));
    GM_registerMenuCommand('Задать MAL ID', () => {
      const id = parseInt(prompt('MAL ID (число из myanimelist.net/anime/ЧИСЛО/):') || '', 10);
      if (id) { GM_setValue(malKey(getInfo().season), id); location.reload(); }
    });
    GM_registerMenuCommand('Сбросить кэш автопоиска MAL ID', () => {
      let n = 0;
      for (const k of GM_listValues()) if (k.startsWith('malc:')) { GM_deleteValue(k); n++; }
      alert(`Удалено записей кэша: ${n}`);
      location.reload();
    });
    GM_registerMenuCommand('Диагностика', () => {
      const out = [
        `URL: ${location.href}`,
        `document.title: ${document.title}`,
        `H1: ${document.querySelector('h1')?.textContent?.trim()}`,
        `alt-названия: ${altTitles().join(' | ')}`,
        `iframes: ${[...document.querySelectorAll('iframe')].map(f => f.src).join(' | ')}`,
        `<video> на странице: ${document.querySelectorAll('video').length}`,
        `getInfo: ${JSON.stringify(getInfo())}`,
        `numberseria-детектор: ${JSON.stringify(detectByNumAttr())}`,
        `highlight-детектор: ${JSON.stringify(detectByHighlight())}`,
        '', '--- элементы с атрибутами серии (numberseria / data-episode …) ---',
      ];
      let n = 0;
      for (const el of document.querySelectorAll('[numberseria],[data-episode],[data-ep],[data-serie],[data-series],[data-number]')) {
        const attrs = [...el.attributes].filter(a => a.name !== 'style').map(a => `${a.name}="${a.value}"`).join(' ');
        out.push(`<${el.tagName.toLowerCase()} ${attrs.slice(0, 140)}> «${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}»`);
        if (++n >= 20) break;
      }
      out.push('', '--- элементы «Серия N» и их стили ---');
      n = 0;
      for (const it of episodeLabels()) {
        const el = it.el, p = el.parentElement, g = p?.parentElement;
        out.push(`<${el.tagName.toLowerCase()} class="${el.className}"> «${el.textContent.trim()}» стиль=[${styleSig(el)}] ← .${p?.className} ← .${g?.className}`);
        if (++n >= 30) break;
      }
      out.push('', '--- элементы, похожие на номер серии ---');
      n = 0;
      for (const el of document.querySelectorAll('body *')) {
        if (el.firstElementChild || el.closest(NOISE)) continue;
        const t = el.textContent.trim();
        if (!t || t.length > 30 || !EP_RE.test(t)) continue;
        const p = el.parentElement;
        if (!KW_RE.test(t) && !/epi|seri|play|list/i.test((p?.className || '') + (p?.id || ''))) continue;
        out.push(`<${el.tagName.toLowerCase()} class="${el.className}" id="${el.id}"> «${t}» ← <${p?.tagName.toLowerCase()} class="${p?.className}" id="${p?.id}">`);
        if (++n >= 40) break;
      }
      out.push('', '--- активные элементы с цифрой ---');
      n = 0;
      for (const el of document.querySelectorAll(ACTIVE_SEL)) {
        const t = el.textContent.trim().replace(/\s+/g, ' ');
        if (!t || t.length > 60 || !/\d/.test(t) || el.closest(NOISE)) continue;
        out.push(`<${el.tagName.toLowerCase()} class="${el.className}"> «${t}» ← <${el.parentElement?.tagName.toLowerCase()} class="${el.parentElement?.className}" id="${el.parentElement?.id}">`);
        if (++n >= 25) break;
      }
      out.push('', '--- элементы со словом «назван» / original / english ---');
      n = 0;
      for (const el of document.querySelectorAll(TEXT_EL)) {
        if (el.children.length > 3) continue;
        const t = el.textContent.trim().replace(/\s+/g, ' ');
        if (!t || t.length > 150 || !/назван|original|english|japanese/i.test(t)) continue;
        out.push(`<${el.tagName.toLowerCase()} class="${el.className}"> «${t}»`);
        if (++n >= 12) break;
      }
      out.push('', '--- select-ы ---');
      document.querySelectorAll('select').forEach(s =>
        out.push(`<select id="${s.id}" class="${s.className}"> выбрано: «${s.selectedOptions?.[0]?.textContent?.trim()}»`));
      showText(out.join('\n'));
    });

    // ----- общение с iframe-плеерами -----
    window.addEventListener('message', async (e) => {
      const d = e.data;
      if (d?.key === 'kodik_player_current_episode') {
        state.kodikEp = Number(d.value?.episode) || null;
        state.kodikSeason = Number(d.value?.season) || null;
        log('Kodik серия:', d.value);
      } else if (d?.type === 'oped-status') {
        state.status = d.text;
        return;
      } else if (d?.type !== 'oped-request') {
        return;
      }
      const info = await fullInfo();
      e.source?.postMessage({ type: 'oped-info', ...info }, '*');
    });

    let lastSent = '';
    setInterval(async () => {
      const frames = document.querySelectorAll('iframe');
      if (!frames.length) return;
      const info = await fullInfo();
      const s = JSON.stringify(info);
      if (s === lastSent) return;
      lastSent = s;
      frames.forEach(f => { try { f.contentWindow.postMessage({ type: 'oped-info', ...info }, '*'); } catch {} });
    }, 3000);

    createSkipper(fullInfo, (t) => { state.status = t; }).start();

  // =====================================================
  // IFRAME (плеер)
  // =====================================================
  } else {
    let latest = null;
    const skipper = createSkipper(
      () => {
        if (!latest) return null;
        if (latest.how !== 'default') return latest;
        // страница серию не определила — пробуем по разметке самого плеера
        let d = null;
        try { d = detectEpisode(); } catch {}
        return d ? { ...latest, episode: d.n, how: 'iframe:' + d.how } : latest;
      },
      (t) => window.top.postMessage({ type: 'oped-status', text: `${location.hostname}: ${t}` }, '*')
    );

    window.addEventListener('message', (e) => {
      if (e.data?.type !== 'oped-info') return;
      latest = e.data;
      log('получил инфо от страницы:', latest);
      skipper.start();
      skipper.refresh();
    });

    let tries = 0;
    const t = setInterval(() => {
      if (latest || ++tries > 30) return clearInterval(t);
      window.top.postMessage({ type: 'oped-request' }, '*');
    }, 2000);
  }
})();
