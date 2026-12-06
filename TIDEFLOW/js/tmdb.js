/* TMDB 元信息补全（可选增强层）
 * 片单仍来自聚合源，这里只按标题回查海报 / 评分 / 年份 / 类型，命中才替换，不命中静默降级。
 * 结果本地缓存 30 天；请求失败不写缓存；单次 4s 超时、最多 3 次尝试，全程不阻塞列表渲染。
 */
(function () {
  'use strict';

  const BASE = 'https://api.tmdb.org/3'; // 备用：https://api.themoviedb.org/3
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJhMzcwNTYzYzFjMDgzZmU0NTVhZWUyZGU1ZTI4MjZkMCIsIm5iZiI6MTcxMTkxMjUxNi41MjEsInN1YiI6IjY2MDliNjQ0MWY5OGQxMDE2M2IyZDFjNCIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.hXSulMpPpXCtXXZ1YBB5itwrbz7VYlBEQ0XW85rqk_s';
  const CACHE_KEY = 'tideflow_tmdb_v2';
  const TTL = 30 * 24 * 3600 * 1000;
  const MISS_TTL = 12 * 3600 * 1000;
  const IMG = 'https://image.tmdb.org/t/p/';

  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { cache = {}; }
  let saving = false;
  function persist() {
    if (saving) return;
    saving = true;
    setTimeout(() => {
      saving = false;
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e) { /* 配额满则放弃 */ }
    }, 1500);
  }

  const SEASON_RE = /第[一二三四五六七八九十百千\d]+[季部]/g;
  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[（(][^)）]*[)）]/g, '')
      .replace(/全集|完整版|国语|粤语|中字|高清|蓝光|在线观看/g, '')
      .replace(/[\s·:：\-—_.,，。!！?？"'“”《》\[\]【】]/g, '');
  }
  function yearIn(s) {
    const m = String(s || '').match(/(19|20)\d{2}/);
    return m ? Number(m[0]) : 0;
  }

  function scoreOf(r, title, year) {
    const tn = norm(title), rn = norm(r.title || r.name);
    let s = 0;
    if (!tn || !rn) return 0;
    if (rn === tn) s = 100;
    else if (rn.startsWith(tn) || tn.startsWith(rn)) s = 62;
    else if (rn.includes(tn) || tn.includes(rn)) s = 34;
    if (!s) return 0;
    const ry = yearIn(r.release_date || r.first_air_date);
    if (year && ry) s += Math.abs(year - ry) <= 1 ? 12 : (Math.abs(year - ry) <= 3 ? 4 : -12);
    else if (year && !ry) s -= 4;
    return s;
  }
  function pick(list, title, year) {
    let best = null, bestS = 0, bestBd = null, bestBdS = 0;
    for (const r of list) {
      const s = scoreOf(r, title, year);
      if (s > bestS) { bestS = s; best = r; }
      if (r.backdrop_path && s > bestBdS) { bestBdS = s; bestBd = r; }
    }
    if (!best || bestS < 60) return null;
    // 同名条目评分接近时，优先带剧照（backdrop）的那条，卡片观感更统一
    if (!best.backdrop_path && bestBd && bestBdS >= bestS - 12) return { r: bestBd, s: bestBdS };
    return { r: best, s: bestS };
  }

  async function request(query) {
    if (!query) return null;
    const url = BASE + '/search/multi?language=zh-CN&include_adult=false&query=' + encodeURIComponent(query);
    for (let attempt = 0; attempt < 3; attempt++) {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
      try {
        const res = await fetch(url, { headers: { Authorization: 'Bearer ' + TOKEN }, signal: ctrl ? ctrl.signal : undefined });
        if (res.ok) {
          const d = await res.json();
          return (d.results || []).filter((x) => x.media_type !== 'person');
        }
        if (res.status === 401 || res.status === 404) return null;
      } catch (e) { /* 网络抖动，重试 */ } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return null;
  }

  function shape(r) {
    return {
      id: r.id,
      type: r.media_type,
      title: r.title || r.name || '',
      poster: r.poster_path ? IMG + 'w342' + r.poster_path : '',
      backdrop: r.backdrop_path ? IMG + 'w780' + r.backdrop_path : '',
      rating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : 0,
      votes: r.vote_count || 0,
      year: yearIn(r.release_date || r.first_air_date) || 0,
      overview: r.overview || '',
      genreIds: r.genre_ids || []
    };
  }

  async function lookup(title, year) {
    const key = norm(title) + '|' + (year || '');
    const hit = cache[key];
    const age = hit ? Date.now() - (hit.at || 0) : Infinity;
    if (hit && hit.v && age < TTL) return hit.v;
    if (hit && !hit.v && age < MISS_TTL) return null;

    const list = await request(title);
    if (!list) return null; // 请求失败：不写缓存，下次还能重试
    let best = pick(list, title, year);

    // 第一季 / 特别版这类标题 TMDB 往往只收录主条目，退一步用去掉季号的名字再查一次
    if (!best) {
      const alt = String(title).replace(SEASON_RE, '').replace(/[\s·:：\-—_]+$/, '').trim();
      if (alt && norm(alt) && norm(alt) !== norm(title)) {
        const l2 = await request(alt);
        if (l2) best = pick(l2, alt, year);
      }
    }

    const v = best ? shape(best.r) : null;
    cache[key] = { at: Date.now(), v };
    persist();
    return v;
  }

  const GENRES = { 28: '动作', 12: '冒险', 16: '动画', 35: '喜剧', 80: '犯罪', 99: '纪录', 18: '剧情', 10751: '家庭', 14: '奇幻', 36: '历史', 27: '恐怖', 10402: '音乐', 9648: '悬疑', 10749: '爱情', 878: '科幻', 10770: '电视电影', 53: '惊悚', 10752: '战争', 37: '西部', 10759: '动作冒险', 10762: '儿童', 10763: '新闻', 10764: '真人秀', 10765: '科幻奇幻', 10766: '肥皂剧', 10767: '脱口秀', 10768: '战争政治' };
  const genreText = (ids) => (ids || []).map((i) => GENRES[i]).filter(Boolean).slice(0, 2).join(' / ');

  function paint(card, v) {
    if (!v) return;
    const thumb = card.querySelector('.thumb');
    if (thumb && v.backdrop) {
      let img = thumb.querySelector('img');
      if (!img) {
        img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = '';
        img.addEventListener('error', () => { img.remove(); thumb.classList.add('noimg'); });
        thumb.insertBefore(img, thumb.firstChild);
      }
      if (img.getAttribute('src') !== v.backdrop) img.src = v.backdrop;
      thumb.classList.remove('noimg');
    }
    if (v.rating > 0 && !card.querySelector('.rate-badge')) {
      const b = document.createElement('span');
      b.className = 'rate-badge';
      b.textContent = '★ ' + v.rating.toFixed(1);
      (thumb || card).appendChild(b);
    }
    const body = card.querySelector('.body');
    if (body && !body.querySelector('.card-meta')) {
      const meta = [];
      if (v.year) meta.push(v.year);
      const g = genreText(v.genreIds);
      if (g) meta.push(g);
      if (meta.length) {
        const d = document.createElement('div');
        d.className = 'card-meta';
        d.textContent = meta.join(' · ');
        const t = body.querySelector('.card-title');
        if (t && t.nextSibling) body.insertBefore(d, t.nextSibling); else body.appendChild(d);
      }
    }
    if (v.overview && body && !card.querySelector('.card-ov')) {
      const o = document.createElement('p');
      o.className = 'card-ov';
      o.textContent = v.overview.length > 58 ? v.overview.slice(0, 58) + '…' : v.overview;
      body.appendChild(o);
    }
    card.dataset.tmdb = '1';
    card.dataset.rating = v.rating || 0;
  }

  const queue = [];
  let running = 0;
  const LIMIT = 4;
  function pump() {
    while (running < LIMIT && queue.length) {
      const job = queue.shift();
      running++;
      lookup(job.title, job.year).then((v) => {
        running--;
        if (v) paint(job.card, v);
        pump();
      }).catch(() => { running--; pump(); });
    }
  }
  function enrichCard(card) {
    if (!card || card.dataset.tmdb) return;
    const title = card.dataset.t || (card.querySelector('.card-title') || {}).textContent;
    if (!title) return;
    const year = Number(card.dataset.y) || 0;
    const hit = cache[norm(title) + '|' + (year || '')];
    if (hit && hit.v) { paint(card, hit.v); return; }
    if (hit && !hit.v) return; // 已知无匹配，直接跳过
    card.dataset.tmdb = 'q';
    queue.push({ card, title, year });
    pump();
  }
  function enrichCards(root) {
    const scope = root || document;
    if (!scope.querySelectorAll) return;
    for (const c of scope.querySelectorAll('.card[data-t]')) {
      if (!c.dataset.tmdb) enrichCard(c);
    }
  }

  window.TMDB = { enrichCards, enrichCard, lookup, norm };
})();
