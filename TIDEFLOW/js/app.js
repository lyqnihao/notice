/* =========================================================
 * 潮汐 TIDEFLOW · 首页逻辑
 * ========================================================= */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const grid = $('#grid');
  const statusBar = $('#statusBar');
  const toast = $('#toast');
  const loadmoreWrap = $('#loadmoreWrap');
  const pager = $('#pager');
  const pagerTip = $('#pagerTip');

  /* ---------- 状态 ---------- */
  const state = {
    enabled: loadEnabled(),
    filterOn: loadFilter(),
    query: '',
    category: '全部',
    sourceOnly: '',
    classId: '',       // 源分类 tid
    classIsTop: false, // 源分类是否为顶层（顶层匹配 type_id_1，子分类匹配 type_name 分类名）
    className: '',     // 源子分类名（子分类匹配用）
    view: 'feed',      // feed | history | favs
    manage: false,     // 历史/收藏管理（多选删除）模式
    selected: new Set(),
    page: 1,            // 当前页码（分页浏览）
    maxPage: 1,         // 已成功到达的最大页码，用于就近页码窗口
    hasMore: true,      // 接口无总数，靠本页是否有数据推断是否还有下一页
    pages: {},          // 每个源已加载页数
    items: [],          // 全部已加载条目（去重后）
    seenKeys: new Set(),
    loading: false,
    emptyLoads: 0,      // 连续加载无新内容的次数（≥2 视为到底）
    scanResults: {},    // sourceId -> { ok, latencyMs, count, directOk, note }
  };

  function loadEnabled() {
    try {
      const raw = localStorage.getItem(CONFIG.storeKey);
      if (raw) {
        const arr = JSON.parse(raw);
        const valid = arr.filter((id) => SOURCES.some((s) => s.id === id));
        if (valid.length) return valid.slice(0, CONFIG.maxActive);
      }
    } catch (e) { /* ignore */ }
    return [...DEFAULT_ENABLED];
  }
  function saveEnabled() {
    localStorage.setItem(CONFIG.storeKey, JSON.stringify(state.enabled));
  }
  function loadFilter() {
    try {
      const v = localStorage.getItem(CONFIG.filterKey);
      if (v !== null) return v === '1';
    } catch (e) { /* ignore */ }
    return true;
  }
  function saveFilter() {
    localStorage.setItem(CONFIG.filterKey, state.filterOn ? '1' : '0');
  }
  const SCAN_KEY = 'tideflow_scan_v1';
  const NSFW_KEY = 'tideflow_nsfw_manual_v1';
  /* 手动 NSFW 标记：修正自动识别误判（true=敏感，false=正常），优先于默认判定 */
  function loadNsfwManual() {
    try {
      const raw = localStorage.getItem(NSFW_KEY);
      NSFW_MANUAL = raw ? (JSON.parse(raw) || {}) : {};
    } catch (e) { NSFW_MANUAL = {}; }
  }
  function saveNsfwManual() {
    try { localStorage.setItem(NSFW_KEY, JSON.stringify(NSFW_MANUAL)); } catch (e) { /* ignore */ }
  }
  loadNsfwManual();
  function saveScanResults() {
    try { localStorage.setItem(SCAN_KEY, JSON.stringify(state.scanResults)); } catch (e) { /* ignore */ }
  }
  function restoreScanResults() {
    try {
      const raw = localStorage.getItem(SCAN_KEY);
      if (raw) state.scanResults = JSON.parse(raw) || {};
    } catch (e) { /* ignore */ }
  }

  /* ---------- 历史 / 收藏 ---------- */
  const HIST_KEY = 'tideflow_history_v1';
  const FAV_KEY = 'tideflow_favs_v1';
  function loadHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(HIST_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function recordHistory(it) {
    try {
      const arr = loadHistory();
      const idx = arr.findIndex((x) => x.key === it.key);
      if (idx > -1) arr.splice(idx, 1);
      // 点卡片即入历史：裁剪集数防 localStorage 超限（200 条 × 100 集约 1.7MB）
      const snap = Object.assign({}, it, { episodes: (it.episodes || []).slice(0, EP_LIMIT) });
      arr.unshift(snap);
      localStorage.setItem(HIST_KEY, JSON.stringify(arr.slice(0, HIST_LIMIT)));
    } catch (e) { /* ignore */ }
  }
  function loadFavs() {
    try {
      const o = JSON.parse(localStorage.getItem(FAV_KEY) || '{}');
      return Object.values(o);
    } catch (e) { return []; }
  }
  function isFav(key) {
    try { return !!JSON.parse(localStorage.getItem(FAV_KEY) || '{}')[key]; } catch (e) { return false; }
  }

  /* ---------- 提示 ---------- */
  let toastTimer = null;
  function showToast(msg, type) {
    toast.textContent = msg;
    toast.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
  }

  /* ---------- 渲染：分类 chips / 源下拉 ---------- */
  const COMMON_CATS = ['电影','电视剧','动漫','综艺','短剧','漫剧','直播','纪录片','动作片','喜剧片','悬疑片','爱情片','科幻片','恐怖片','古装剧'];

  function renderCatChips() {
    const box = $('#catChips');
    if (!box) return;
    // 从已加载内容里收集真实分类
    const set = {};
    state.items.forEach((it) => {
      (it.tags || []).forEach((t) => { if (t && !/^\d{4}$/.test(t)) set[t] = 1; });
    });
    const dynamicCats = Object.keys(set).slice(0, 12);
    const opts = ['全部'].concat(COMMON_CATS.slice(0, 7)).concat(dynamicCats).slice(0, 19);
    box.innerHTML = opts.map((c) =>
      '<span class="chip' + ((state.query === c || (c === '全部' && !state.query)) ? ' active' : '') + '" data-cat="' + c + '">' + c + '</span>'
    ).join('');
    box.querySelectorAll('.chip').forEach((el) => {
      el.addEventListener('click', () => {
        const c = el.dataset.cat;
        goSearch(c === '全部' ? '' : c);
        renderCatChips();
      });
    });
  }

  // 第二行分类：从源接口拉到的真实分类（tid），跟随当前选择的源
  async function loadSourceCategories() {
    const box = $('#catChips2');
    if (!box) return;
    let lunaDef = null; // 当前用于分类树的采集站源（LunaTV 子站或手动添加的苹果CMS 线路）
    if (state.sourceOnly) {
      const d = SOURCES.find((s) => s.id === state.sourceOnly);
      if (d && d.type === 'api' && ADAPTERS[d.id] && ADAPTERS[d.id]._api) lunaDef = d;
    } else {
      lunaDef = SOURCES.find((s) => state.enabled.includes(s.id) && s.type === 'api' && ADAPTERS[s.id] && ADAPTERS[s.id]._api);
    }
    // 过滤开启时：敏感源不参与分类树（其分类标签也不应出现）
    if (lunaDef && state.filterOn && isNsfwSource(lunaDef)) lunaDef = null;
    if (!lunaDef) { box.innerHTML = ''; return; }
    try {
      const ad = ADAPTERS[lunaDef.id];
      if (!ad || !ad._api) return;
      // 分类树 + 一页数据并行拉取：用数据真实分类体系校验分类树，无效分类（数据里不存在）不显示
      const [res, vres] = await Promise.all([
        siteFetch({ direct: ad._direct }, ad._api + '?ac=list', CONFIG.requestTimeout),
        siteFetch({ direct: ad._direct }, ad._api + '?ac=videolist&pg=1&limit=50', CONFIG.requestTimeout),
      ]);
      const j = await res.json();
      const vj = await vres.json();
      const cls = (j && j.class) || [];
      const vlist = Array.isArray(vj && vj.list) ? vj.list : [];
      const tid1Set = new Set(vlist.map((v) => String(v.type_id_1 == null ? '' : v.type_id_1)).filter(Boolean));
      const tnameSet = new Set(vlist.map((v) => String(v.type_name || '').trim()).filter(Boolean));
      const flat = [];
      const seen = new Set();
      cls.forEach((c) => {
        const isTop = (c.type_pid === undefined || c.type_pid === null || String(c.type_pid) === '0');
        if (isTop && c.type_id && c.type_name) {
          // 顶层分类（电影/连续剧/综艺…）直接保留：苹果 CMS 标准 type_id_1 体系，第一页数据抽样可能不覆盖
          if (!seen.has('t:' + c.type_name)) { seen.add('t:' + c.type_name); flat.push({ id: c.type_id, name: c.type_name, isTop: true }); }
        }
        (c.list || []).forEach((sub) => {
          // 子分类：仅保留数据 type_name 真实存在的（部分源分类树含数据体系外的虚分类）
          if (sub.type_id && sub.type_name && tnameSet.has(String(sub.type_name).trim())) {
            if (!seen.has('n:' + sub.type_name)) { seen.add('n:' + sub.type_name); flat.push({ id: sub.type_id, name: sub.type_name, isTop: false }); }
          }
        });
      });
      // 数据聚合的叶子分类（type_name，type_id 体系之外的精确分类）
      vlist.forEach((v) => {
        const tn = String(v.type_name || '').trim();
        if (tn && !seen.has('n:' + tn)) {
          seen.add('n:' + tn);
          flat.push({ id: tn, name: tn, isTop: false });
        }
      });
      // 切换源后原分类失效，清掉
      if (state.classId && !flat.some((o) => String(o.id) === String(state.classId))) {
        state.classId = '';
      }
      const opts = [{ id: '', name: '全部' }].concat(flat.slice(0, 24));
      box.innerHTML = opts.map((o) =>
        '<span class="chip' + (String(state.classId) === String(o.id) ? ' active' : '') + '" data-tid="' + o.id + '" data-istop="' + (o.isTop ? '1' : '0') + '">' + esc(o.name) + '</span>'
      ).join('');
      box.querySelectorAll('.chip').forEach((el) => {
        el.addEventListener('click', () => {
          state.classId = el.dataset.tid;
          state.classIsTop = el.dataset.istop === '1';
          state.className = el.textContent; // 子分类按分类名匹配（type_name）
          // 关键：分类树来自 lunaDef（当前所选/首个 LunaTV 源），
          // 点击分类时必须聚焦到该源，否则 tid 对所有源同时生效、其余源返回全部，看起来像没筛选
          if (lunaDef && state.classId) state.sourceOnly = lunaDef.id;
          state.query = '';
          $('#searchInput').value = '';
          renderChips();
          loadSourceCategories();
          loadFeed(true);
        });
      });
    } catch (e) { /* ignore */ }
  }

  function renderChips() {
    const box = $('#chips');
    // 分类标签跟随当前启用的源：全部 + 各启用源（过滤开启时排除敏感源）
    const defs = activeSourceDefs().filter((d) => !(state.filterOn && isNsfwSource(d)));
    const opts = [{ id: '', name: '全部' }].concat(defs.map((d) => ({ id: d.id, name: d.name })));
    box.innerHTML = opts.map((o) =>
      '<span class="chip' + (state.sourceOnly === o.id ? ' active' : '') + '" data-src="' + o.id + '">' + esc(o.name) + '</span>'
    ).join('');
    box.querySelectorAll('.chip').forEach((el) => {
      el.addEventListener('click', () => {
        state.sourceOnly = el.dataset.src;
        state.query = '';
        state.classId = '';
        $('#searchInput').value = '';
        renderChips();
        loadSourceCategories();
        loadFeed(true);
      });
    });
  }

  /* ---------- 过滤开关（位于更新源面板） ---------- */
  function renderFilterSwitch() {
    const check = $('#filterCheck');
    if (check) check.checked = state.filterOn;
  }

  /* ---------- 数据获取 ---------- */
  function activeSourceDefs() {
    return SOURCES.filter((s) => state.enabled.includes(s.id));
  }

  async function fetchSource(src, page) {
    const adapter = ADAPTERS[src.id];
    if (!adapter) return [];
    return adapter.fetch({
      query: state.query ? searchMain(state.query) : state.query,
      category: state.category,
      page,
      sourceOnly: state.sourceOnly,
      classId: state.classId,
      classIsTop: state.classIsTop,
      className: state.className,
    });
  }

  let autoRetries = 0;
  /* ---------- 首页状态快照：从播放页后退时保留搜索 / 选中源 / 分类 / 滚动位置 ---------- */
  const HOME_STATE_KEY = 'tideflow_home_state_v1';
  let homeSnap = null;
  function saveHomeState() {
    try {
      localStorage.setItem(HOME_STATE_KEY, JSON.stringify({
        q: state.query, sourceOnly: state.sourceOnly, classId: state.classId,
        classIsTop: state.classIsTop, className: state.className, view: state.view,
        page: state.page || 1, y: window.scrollY || 0, at: Date.now(),
      }));
    } catch (e) { /* ignore */ }
  }
  function readHomeState() {
    try {
      let force = false;
      try { force = new URLSearchParams(location.hash.slice(1)).get('restore') === '1'; } catch (e2) { force = false; }
      const nav = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0]) || {};
      if (!force && nav.type !== 'back_forward') return null; // 普通刷新照常重置；只有后退/前进，或按钮兜底带回 restore=1 时才恢复
      const st = JSON.parse(localStorage.getItem(HOME_STATE_KEY) || 'null');
      if (!st || (Date.now() - (st.at || 0)) > 30 * 60 * 1000) return null;
      return st;
    } catch (e) { return null; }
  }

  /* 分页加载：接口不返回总数，靠 hasMore 推断；每页只保留一页 DOM */
  async function loadFeed(reset, targetPage) {
    if (state.loading) return;
    state.loading = true;
    const t0 = performance.now();

    if (reset) {
      state.page = Math.max(1, Math.round(targetPage || 1));
      state.maxPage = state.page;
      state.hasMore = true;
      state.items = [];
      state.seenKeys.clear();
      autoRetries = 0;
      renderFilterSwitch();
      updateStatus(null, true);
    }

    // 过滤开关开启时排除敏感源；聚焦源若被过滤则自动解除聚焦
    if (state.filterOn && state.sourceOnly) {
      const soDef = SOURCES.find((s) => s.id === state.sourceOnly);
      if (soDef && isNsfwSource(soDef)) {
        state.sourceOnly = '';
        renderChips();
      }
    }
    const defs = activeSourceDefs()
      .filter((d) => !(state.filterOn && isNsfwSource(d)))
      .filter((d) => !state.sourceOnly || d.id === state.sourceOnly);
    const all = [];
    const fails = [];
    const totals = {};
    const reqPage = state.page;

    try {
      await Promise.all(defs.map(async (src) => {
        try {
          const items = await fetchSource(src, reqPage);
          const ad = ADAPTERS[src.id];
          if (ad && ad._total) totals[src.name] = ad._total;
          // 分类筛空：该分类在此源无内容 → 降级回退全部内容并提示
          if (state.classId && ad && ad._classifiedEmpty && reset) {
            const name = state.className || '';
            state.classId = '';
            state.classIsTop = false;
            state.className = '';
            setTimeout(() => {
              showToast('「' + name + '」在此源暂无内容，已显示全部');
              loadSourceCategories();
              loadFeed(true);
            }, 500);
          }
          all.push({ src, items });
        } catch (e) {
          fails.push(src.name);
        }
      }));

      const added = [];
      const lunaSeen = {};
      for (const { src, items } of all) {
        for (const it of items) {
          if (!it || state.seenKeys.has(it.key)) continue;
          if (isPromoContent(it)) continue;
          if (state.filterOn && isFilteredContent(it)) continue;
          if (it.sourceId && it.sourceId.indexOf('luna:') === 0) {
            const dk = lunaDedupKey(it);
            if (lunaSeen[dk]) {
              lunaSeen[dk].streams.push({ name: it.source, url: it.direct, episodes: it.episodes || [] });
              continue;
            }
            it.streams = [{ name: it.source, url: it.direct, episodes: it.episodes || [] }];
            lunaSeen[dk] = it;
          }
          state.seenKeys.add(it.key);
          state.items.push(it);
          added.push(it);
        }
      }

      // hasMore：本页任一源取到内容就认为后面可能还有；全部为空即到底（上限 30 页兜底）
      const raw = all.reduce((n, x) => n + ((x.items && x.items.length) || 0), 0);
      state.hasMore = raw > 0 && reqPage < 30;
      state.maxPage = Math.max(state.maxPage || reqPage, reqPage);

      // 搜索模式按相关度排序，浏览模式轮转混合排布
      let merged;
      if (state.query) {
        const q = state.query.trim().toLowerCase();
        const scored = state.items.slice().map((it, idx) => ({ it, idx, s: searchScore(it, q) }));
        scored.sort((a, b) => (b.s - a.s) || (a.idx - b.idx));
        const keep = scored.filter((x) => x.s > 0);
        merged = (keep.length ? keep : scored.slice(0, 12)).map((x) => x.it);
      } else {
        merged = roundRobin(state.items.slice(), defs.map((d) => d.id));
      }

      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
      updateStatus({ total: state.items.length, fails, elapsed, counts: all.map(({ src, items }) => [src.name, items.length]), totals });
      renderCards(merged, true);
      renderPager();

      // 全部源接口都报错才自动重试，最多 2 次
      if (reset && defs.length && fails.length === defs.length && autoRetries < 2) {
        autoRetries++;
        setTimeout(() => {
          if (!state.loading) { showToast('接口全部超时，正在自动重试（第 ' + autoRetries + ' 次）…'); loadFeed(true, reqPage); }
        }, 1200);
      }
    } finally {
      state.loading = false;
    }
  }
  /* LunaTV 同片名去重 key：去掉空白/标点后小写 */
  function lunaDedupKey(it) {
    return (it.title || '').replace(/[\s\u3000:：《》"'·.\-!！?？,，。]/g, '').toLowerCase();
  }

  /* 搜索词归一化：去季后缀 + 去标点空白，用于「刚播那部」精确回捞 */
  function normForSearch(s) {
    return String(s || '').toLowerCase()
      .replace(/第[一二三四五六七八九十百千万\d]+[季部集]/g, '')
      .replace(/[？?！!。，,；;、：:【】\[\]()（）"'“”《》·.\-—\s]+/g, '');
  }

  /* 拆出搜索核心词：去季后缀/停用词/标点，中文按标点分段、英文按空格拆词 */
  function searchTerms(q) {
    let s = String(q || '').toLowerCase();
    s = s.replace(/第[一二三四五六七八九十百千万\d]+[季部集]/g, ' ');
    s = s.replace(/全集|完整版|国语|粤语|中字|高清|蓝光/g, ' ');
    s = s.replace(/[？?！!。，,；;、：:【】\[\]()（）"'“”《》·.\-—]/g, ' ');
    const cjk = s.replace(/[\x00-\x7f]+/g, ' '); // 中文段
    const ascii = s.replace(/[^\x00-\x7f]+/g, ' '); // 英文词
    const terms = [];
    for (const seg of (cjk + ' ' + ascii).split(/\s+/)) {
      const t = seg.trim();
      if (!t) continue;
      if (/^[\x00-\x7f]+$/.test(t)) { if (t.length >= 3) terms.push(t); }
      else if (t.length >= 2) terms.push(t);
    }
    return terms;
  }

  /* 源站搜索主词：取标题主体（第一段、去季后缀），长标题不再整串传给源站 */
  function searchMain(q) {
    let s = String(q || '').trim();
    s = s.replace(/第[一二三四五六七八九十百千万\d]+[季部集]/g, '');
    s = s.replace(/全集|完整版|国语|粤语|中字|高清|蓝光/g, '');
    const segs = s.split(/[？?！!。，,；;、：:【】\[\]()（）"'“”《》·.\-—\s]+/).map((x) => x.trim()).filter((x) => x.length >= 2);
    return (segs.length ? segs[0] : s.trim()) || q.trim();
  }

  /* 搜索结果相关度：精确 > 归一化相等（刚播那部）> 前缀 > 包含 > 分词命中 > 标签/演员 */
  function searchScore(it, q) {
    const t = (it.title || '').toLowerCase();
    if (t === q) return 100;
    const tn = normForSearch(t);
    const qn = normForSearch(q);
    if (tn && qn && tn === qn) return 90;
    if (t.startsWith(q)) return 60;
    if (t.includes(q)) return 30;
    const terms = searchTerms(q);
    if (terms.length) {
      let hit = 0;
      for (const w of terms) if (t.includes(w)) hit++;
      if (hit === terms.length && terms.length > 1) return 45;
      if (hit) return 15 + hit * 10;
    }
    const tagHit = (it.tags || []).concat(it.actors || []).some((x) => String(x).toLowerCase().includes(q));
    return tagHit ? 15 : 0;
  }

  function roundRobin(list, order) {    const buckets = {};
    const out = [];
    for (const it of list) {
      (buckets[it.sourceId] = buckets[it.sourceId] || []).push(it);
    }
    let i = 0;
    while (true) {
      let any = false;
      for (const id of order) {
        const b = buckets[id];
        if (b && i < b.length) { out.push(b[i]); any = true; }
      }
      if (!any) break;
      i++;
    }
    return out;
  }

  /* ---------- 渲染 ---------- */
  function updateStatus(info, loading) {
    if (loading) {
      statusBar.innerHTML = '<span class="warn">正在聚合各源内容…</span>';
      return;
    }
    if (!info) return;
    let html = '<span>版本号：v' + CONFIG.version + '</span>';
    html += '<span>第 <b>' + state.page + '</b> 页</span>';
    if (info.counts && info.counts.length) {
      html += info.counts.map(([n, c]) => {
        if (state.filterOn && FILTER_SOURCE_HINT.test(n)) return '';
        const t = info.totals && info.totals[n];
        // 分类模式下 total=-1 不显示库藏数
        return '<span>' + esc(n) + (t && t > 0 ? ' 库藏约 <b>' + fmtCount(t) + '</b>' : '') + '</span>';
      }).join('');
    }
    if (info.fails && info.fails.length) {
      html += '<span class="err">' + info.fails.map((n) => n + ' 超时').join('；') + '</span>';
    }
    statusBar.innerHTML = html;
  }

  function renderCards(list, reset, opts) {
    opts = opts || {};
    if (reset) grid.innerHTML = '';
    if (!list.length && !grid.children.length) {
      grid.innerHTML =
        '<div class="empty-tip" style="grid-column:1/-1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5v5M14.5 9.5v5"/></svg>' +
        '<p>没有找到内容 —— 换个关键词，或去「更新源」面板体检一下各源可达性。</p></div>';
      loadmoreWrap.style.display = 'none';
      return;
    }
    grid.querySelector('.empty-tip')?.remove();
    const frag = document.createDocumentFragment();
    for (const it of list) frag.appendChild(cardEl(it, opts));
    grid.appendChild(frag);
    if (window.TMDB && !opts.selectable) window.TMDB.enrichCards(grid);
  }

  /* ===== 榜单行（豆瓣公开榜单 → 静态索引 → 点片名回聚合源找片源）===== */
  let boardSearchSeq = 0;
  function coreTitle(t) {
    return String(t || '')
      .replace(/[（(][^)）]*[)）]/g, '')
      .replace(/第[一二三四五六七八九十百\d]+季/g, '')
      .replace(/[·・:：|｜—\-].*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function boardSearch(title) {
    const seq = ++boardSearchSeq;
    goSearch(title);
    const core = coreTitle(title);
    if (!core || core === title) return;
    // 聚合源的片名通常不带季号/副标题，整名没结果时自动用主名再搜一次
    setTimeout(() => {
      if (seq !== boardSearchSeq) return;      // 用户已经换了别的搜索
      if (state.query !== title) return;
      if (state.items.length) return;          // 已有结果就不打扰
      showToast('没匹配到，改用「' + core + '」再搜一次');
      goSearch(core);
    }, 6000);
  }

  function boardCard(it) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bcard';
    b.title = it.title + (it.rate ? ' · 豆瓣 ' + it.rate : '') + '　点按查找片源';
    const poster = document.createElement('span');
    poster.className = 'bcard-poster';

    const putPlaceholder = () => {
      const ph = document.createElement('span');
      ph.className = 'bcard-ph';
      ph.textContent = (it.title || '').slice(0, 2);
      poster.insertBefore(ph, poster.firstChild);
    };
    // 本地没这张海报时的兜底：先问 TMDB 要一张 2:3 竖版，拿不到再退文字卡
    const tryRemote = () => {
      if (!window.TMDB || !it.title) { putPlaceholder(); return; }
      window.TMDB.lookup(it.title, 0).then((v) => {
        if (!poster.isConnected) return;
        if (!v || !v.poster) { if (!poster.querySelector('.bcard-ph')) putPlaceholder(); return; }
        const im = document.createElement('img');
        im.loading = 'lazy';
        im.alt = '';
        im.addEventListener('error', () => im.remove());
        im.src = v.poster;
        poster.insertBefore(im, poster.firstChild);
      }).catch(() => { if (poster.isConnected && !poster.querySelector('.bcard-ph')) putPlaceholder(); });
    };

    if (it.cover) {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = '';
      img.addEventListener('error', () => { img.remove(); tryRemote(); });
      img.src = it.cover;
      poster.appendChild(img);
    } else {
      tryRemote();
    }

    const rank = document.createElement('span');
    rank.className = 'bcard-rank' + (it.rank <= 3 ? ' top' : '');
    rank.textContent = it.rank;
    poster.appendChild(rank);
    if (it.rate) {
      const rt = document.createElement('span');
      rt.className = 'bcard-rate';
      rt.textContent = it.rate;
      poster.appendChild(rt);
    }
    const name = document.createElement('span');
    name.className = 'bcard-title';
    name.textContent = it.title;
    b.appendChild(poster);
    b.appendChild(name);
    b.addEventListener('click', () => {
      showToast('正在聚合源中查找：' + it.title);
      boardSearch(it.title);
    });
    return b;
  }

  function boardUrl(bd) {
    const inner = 'https://movie.douban.com/j/search_subjects?type=' + bd.type +
      '&tag=' + encodeURIComponent(bd.tag) + '&page_limit=' + (CONFIG.boardsLimit || 20) + '&page_start=0';
    return CONFIG.boardsProxy + encodeURIComponent(inner);
  }

  async function fetchBoard(bd) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), CONFIG.boardsTimeout || 8000) : null;
    try {
      const res = await fetch(boardUrl(bd), { signal: ctrl ? ctrl.signal : undefined, cache: 'no-store' });
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      const items = (data.subjects || []).slice(0, CONFIG.boardsLimit || 20).map((x, i) => ({
        rank: i + 1,
        title: (x.title || '').replace(/\s+/g, ' ').trim(),
        rate: x.rate || '',
        id: x.id || '',
        cover: x.id ? 'assets/douban/' + x.id + '.jpg' : '', // 有本地缓存海报就用，没有就文字卡
        url: x.url || ''
      })).filter((x) => x.title);
      return items.length ? items : null;
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function loadLocalBoards() {
    try {
      const res = await fetch(CONFIG.boardsLocal || 'data/boards.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      return (data && data.boards) || [];
    } catch (e) {
      return [];
    }
  }

  function renderBoards(boards) {
    const wrap = $('#boards');
    if (!wrap) return;
    wrap.innerHTML = '';
    for (const bd of boards) {
      const sec = document.createElement('div');
      sec.className = 'board';
      const head = document.createElement('div');
      head.className = 'board-head';
      head.innerHTML = '<h2 class="board-name">' + esc(bd.name) + '</h2><span class="board-sub">豆瓣榜单 · ' + bd.items.length + ' 部</span>';
      const rail = document.createElement('div');
      rail.className = 'rail';
      for (const it of bd.items) rail.appendChild(boardCard(it));
      sec.appendChild(head);
      sec.appendChild(rail);
      wrap.appendChild(sec);
    }
    wrap.hidden = false;
  }

  /* 榜单：优先运行时从豆瓣中转拉最新，失败回落本地静态索引 */
  async function loadBoards() {
    const wrap = $('#boards');
    if (!wrap) return;
    // 先用本地快照秒开，避免等中转；随后用线上最新数据替换
    const local = await loadLocalBoards();
    if (local.length) renderBoards(local);
    if (!(CONFIG.boardsProxy && CONFIG.boards && CONFIG.boards.length)) return;
    const got = await Promise.all(CONFIG.boards.map(async (bd) => ({
      id: bd.id, name: bd.name, items: await fetchBoard(bd)
    })));
    const live = got.filter((x) => x.items && x.items.length);
    if (!live.length) return;              // 中转不可用：保留本地快照
    renderBoards(live);
    wrap.dataset.live = '1';
  }

  function cardEl(it, opts) {
    opts = opts || {};
    const art = document.createElement('article');
    art.className = 'card';
    art.dataset.key = it.key;

    // 标签：拆逗号，过滤掉搜不到的通用类型词，优先演员
    const GENRE_WORDS = new Set(['剧情','喜剧','动作','爱情','科幻','恐怖','惊悚','悬疑','犯罪','战争','历史','古装','武侠','奇幻','冒险','动画','纪录片','短片','微电影','国产','港台','欧美','日本','韩国','大陆','海外','普通话','粤语','英语','中文字幕']);
    const splitTags = (arr) => (arr || []).flatMap((t) => String(t).split(/[,，、/]/)).map((s) => s.trim()).filter(Boolean);
    const actorTags = splitTags(it.actors);
    let otherTags = splitTags(it.tags).filter((t) => !GENRE_WORDS.has(t) && !/^\d{4}$/.test(t) && !actorTags.includes(t));
    const tags = actorTags.slice(0, 2).concat(otherTags.slice(0, 1)).slice(0, 3);
    const tagsHtml = tags.map((t) => {
      const isActor = actorTags.includes(t);
      return '<span class="tag' + (isActor ? ' actor' : '') + '" data-q="' + escAttr(t) + '">' + esc(t) + '</span>';
    }).join('');

    // 供 TMDB 元信息层回查（片单仍来自聚合源，元信息只是补充）
    const yTag = splitTags(it.tags).find((t) => /^(19|20)\d{2}$/.test(t));
    const yInTitle = (String(it.title || '').match(/(19|20)\d{2}/) || [])[0];
    art.dataset.t = it.title || '';
    art.dataset.y = String(yTag || yInTitle || '');

    const badge = it.source + ((it.streams && it.streams.length > 1) ? ' ×' + it.streams.length : '');
    if (opts.selectable && state.selected.has(it.key)) art.classList.add('selected');
    // 集数角标（卡片本体）
    let epBadge = '';
    const nEps = (it.episodes && it.episodes.length) || 0;
    if (nEps > 1) {
      epBadge = '<span class="dur-badge ep-badge">' + (it.ep != null && it.ep >= 0 ? '第' + (it.ep + 1) + '/' + nEps + '集' : nEps + '集') + '</span>';
    }
    // 续播进度信息（纯展示，无按钮；点卡片即续播）
    let progHtml = '';
    if (it.time && it.duration && it.duration > it.time + 30) {
      const pct = Math.min(100, Math.round((it.time / it.duration) * 100));
      progHtml = '<div class="prog-row"><span class="prog-bar"><i style="width:' + pct + '%"></i></span>' +
        '<span class="prog-txt">上次看到 ' + fmtDur(it.time) + '</span></div>';
    }
    art.innerHTML =
      '<div class="thumb' + (it.thumb ? '' : ' noimg') + '">' +
        (it.thumb ? '<img loading="lazy" src="' + escAttr(it.thumb) + '" alt="" onerror="this.parentElement.classList.add(\'noimg\');this.remove()">' : '') +
        '<div class="thumb-ph">' + esc((it.title || '?').charAt(0).toUpperCase()) + '</div>' +
        '<span class="src-badge">' + esc(badge) + '</span>' +
        (opts.selectable ? '<span class="sel-check">' + (state.selected.has(it.key) ? '✓' : '') + '</span>' : '') +
        (opts.onDelete && !opts.selectable ? '<button class="del-btn" title="从列表中移除">×</button>' : '') +
        (it.duration ? '<span class="dur-badge">' + fmtDur(it.duration) + '</span>' : '') +
        epBadge +
        '<span class="play-hint"><span class="ph-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="#221503"><path d="M8 5v14l11-7z"/></svg></span></span>' +
      '</div>' +
      '<div class="body">' +
        '<h3 class="card-title">' + esc(it.title) + '</h3>' +
        progHtml +
        '<div class="card-tags">' + tagsHtml + '</div>' +
      '</div>';

    art.addEventListener('click', (e) => {
      const chip = e.target.closest('.tag');
      if (chip) {
        e.stopPropagation();
        goSearch(chip.dataset.q);
        return;
      }
      if (e.target.closest('.del-btn')) {
        e.stopPropagation();
        if (opts.onDelete) opts.onDelete(it);
        return;
      }
      if (opts.selectable) {
        e.stopPropagation();
        if (state.selected.has(it.key)) state.selected.delete(it.key);
        else state.selected.add(it.key);
        art.classList.toggle('selected', state.selected.has(it.key));
        const chk = art.querySelector('.sel-check');
        if (chk) chk.textContent = state.selected.has(it.key) ? '✓' : '';
        updateViewStatus(state.view === 'history' ? '播放历史' : '我的收藏', state.view === 'history' ? clearHistory : clearFavs);
        return;
      }
      // 点卡片直接续播（带上次集数与进度）
      openPlayer(it, { st: it.st, ep: it.ep, t: it.time });
    });
    return art;
  }

  /* ---------- 版本提示条 ---------- */
  function showVersionBanner(oldV, newV) {
    if ($('#verBanner')) return;
    const bar = document.createElement('div');
    bar.id = 'verBanner';
    bar.className = 'ver-banner';
    bar.innerHTML = '站点已更新到 <b>v' + esc(newV) + '</b>（本地记录 v' + esc(oldV) + '）—— <button id="verRefreshBtn" class="btn mini">刷新加载最新</button>';
    const tb = document.querySelector('.toolbar');
    if (tb && tb.parentNode) tb.parentNode.insertBefore(bar, tb.nextSibling);
    const btn = $('#verRefreshBtn');
    if (btn) btn.addEventListener('click', () => {
      try { localStorage.setItem('tideflow_ver_v1', CONFIG.version); } catch (e) { /* ignore */ }
      location.reload();
    });
  }

  /* 分页条：就近页码 + 上一页 / 下一页；只有 hasMore=true 才露出后面的页码 */
  function renderPager() {
    if (!pager) return;
    const p = state.page;
    const known = state.maxPage || p;
    const top = state.hasMore ? Math.max(known, p) + 1 : Math.max(known, p); // 最多可点到的页
    let hi = Math.max(p + 2, Math.min(top, p + 3));
    let lo = Math.max(1, hi - 4);
    if (lo === 1) hi = Math.min(hi, 5);
    hi = Math.max(hi, p);
    let html = '<button data-page="' + (p - 1) + '"' + (p <= 1 ? ' disabled' : '') + '>上一页</button>';
    if (lo > 1) {
      html += '<button data-page="1">1</button>';
      if (lo > 2) html += '<span class="dots">…</span>';
    }
    for (let n = lo; n <= hi; n++) {
      html += '<button data-page="' + n + '"' + (n === p ? ' class="cur"' : '') + '>' + n + '</button>';
    }
    html += '<button data-page="' + (p + 1) + '"' + (state.hasMore ? '' : ' disabled') + '>下一页</button>';
    pager.innerHTML = html;
    pagerTip.textContent = '第 ' + p + ' 页 · 本页 ' + state.items.length + ' 部' + (state.hasMore ? '' : ' · 已到底');
    loadmoreWrap.style.display = 'block';
  }
  function maxClickablePage() {
    const known = state.maxPage || state.page;
    return state.hasMore ? Math.max(known, state.page) + 1 : Math.max(known, state.page);
  }

  /* ---------- 跳转 ---------- */
  function openPlayer(it, opts) {
    opts = opts || {};
    try {
      localStorage.setItem(CONFIG.currentKey, JSON.stringify(it));
      recordHistory(it);
    } catch (e) { /* ignore */ }
    let url = 'player.html#v=' + CONFIG.version;
    const parts = [];
    if (opts.st != null) parts.push('st=' + opts.st);
    if (opts.ep != null) parts.push('ep=' + opts.ep);
    if (opts.t != null && opts.t > 0) parts.push('t=' + Math.round(opts.t));
    parts.push('home=1'); // 来源标记写进地址，兼容不发 referrer / 限制 sessionStorage 的浏览器
    url += '&' + parts.join('&');
    location.href = url; // 独立播放页：保留分享链接、新标签打开与浏览器原生导航
  }
  function goSearch(q) {
    state.query = q;
    state.category = '全部';
    state.classId = '';
    state.view = 'feed';
    $('#histBtn').classList.remove('active');
    $('#favBtn').classList.remove('active');
    $('#searchInput').value = q;
    renderChips();
    loadFeed(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- 历史 / 收藏视图 ---------- */
  function viewOpts(view) {
    const opts = { onDelete: view === 'history' ? removeHistory : removeFav };
    if (state.manage) opts.selectable = true;
    return opts;
  }
  function renderViewList(list, emptyMsg, view) {
    loadmoreWrap.style.display = 'none';
    if (!list.length) {
      grid.innerHTML =
        '<div class="empty-tip" style="grid-column:1/-1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5v5M14.5 9.5v5"/></svg>' +
        '<p>' + esc(emptyMsg) + '</p></div>';
      return;
    }
    renderCards(list, true, viewOpts(view));
  }
  function updateViewStatus(title, clearFn) {
    if (state.manage) {
      statusBar.innerHTML = '<span>版本号：v' + CONFIG.version + '</span><span>' + esc(title) + '（管理）</span>' +
        '<button class="btn ghost mini" id="selAllBtn">全选</button>' +
        '<button class="btn ghost mini danger" id="selDelBtn">删除选中（' + state.selected.size + '）</button>' +
        '<button class="btn ghost mini" id="exitManageBtn">完成</button>';
      $('#selAllBtn').addEventListener('click', () => {
        const all = viewFiltered(state.view === 'history' ? loadHistory() : loadFavs());
        state.selected.clear();
        all.forEach((x) => state.selected.add(x.key));
        updateViewStatus(title, clearFn);
        reapplyManageClass();
      });
      $('#selDelBtn').addEventListener('click', () => {
        if (!state.selected.size) { showToast('还没有选中任何条目', 'err'); return; }
        if (state.view === 'history') removeHistoryByKeys([...state.selected]);
        else removeFavByKeys([...state.selected]);
      });
      $('#exitManageBtn').addEventListener('click', () => { state.manage = false; state.selected.clear(); renderCurrentView(); });
      return;
    }
    statusBar.innerHTML = '<span>版本号：v' + CONFIG.version + '</span><span>' + esc(title) + '</span>' +
      '<button class="btn ghost mini" id="manageBtn">管理</button>' +
      (clearFn ? '<button class="btn ghost mini" id="clearViewBtn">清空全部</button>' : '');
    const m = $('#manageBtn');
    if (m) m.addEventListener('click', () => { state.manage = true; renderCurrentView(); });
    const b = $('#clearViewBtn');
    if (b) b.addEventListener('click', clearFn);
  }
  function renderCurrentView() {
    if (state.view === 'history') {
      updateViewStatus('播放历史', clearHistory);
      renderViewList(viewFiltered(loadHistory()), '还没有播放记录 —— 去首页看几部，它们会出现在这里', 'history');
    } else {
      updateViewStatus('我的收藏', clearFavs);
      renderViewList(viewFiltered(loadFavs()), '还没有收藏 —— 在播放页点右上角星标收藏', 'favs');
    }
  }
  /* 视图（历史/收藏）按内容安全过滤开关过滤 */
  function viewFiltered(arr) {
    return state.filterOn ? arr.filter((x) => !isFilteredContent(x)) : arr;
  }
  function reapplyManageClass() {
    grid.querySelectorAll('.card').forEach((c) => {
      const on = state.selected.has(c.dataset.key);
      c.classList.toggle('selected', on);
      const chk = c.querySelector('.sel-check');
      if (chk) chk.textContent = on ? '✓' : '';
    });
  }
  function removeHistoryByKeys(keys) {
    try {
      const arr = loadHistory().filter((x) => !keys.includes(x.key));
      localStorage.setItem(HIST_KEY, JSON.stringify(arr));
    } catch (e) { /* ignore */ }
    state.selected.clear();
    showToast('已删除选中 ' + keys.length + ' 条历史', 'ok');
    renderCurrentView();
  }
  function removeFavByKeys(keys) {
    try {
      const o = JSON.parse(localStorage.getItem(FAV_KEY) || '{}');
      keys.forEach((k) => delete o[k]);
      localStorage.setItem(FAV_KEY, JSON.stringify(o));
    } catch (e) { /* ignore */ }
    state.selected.clear();
    showToast('已取消收藏 ' + keys.length + ' 条', 'ok');
    renderCurrentView();
  }
  function removeHistory(it) {
    try {
      const arr = loadHistory().filter((x) => x.key !== it.key);
      localStorage.setItem(HIST_KEY, JSON.stringify(arr));
    } catch (e) { /* ignore */ }
    showToast('已从历史移除', 'ok');
    renderCurrentView();
  }
  function clearHistory() {
    try { localStorage.removeItem(HIST_KEY); } catch (e) { /* ignore */ }
    showToast('播放历史已清空', 'ok');
    renderCurrentView();
  }
  function removeFav(it) {
    try {
      const o = JSON.parse(localStorage.getItem(FAV_KEY) || '{}');
      delete o[it.key];
      localStorage.setItem(FAV_KEY, JSON.stringify(o));
    } catch (e) { /* ignore */ }
    showToast('已取消收藏', 'ok');
    renderCurrentView();
  }
  function clearFavs() {
    try { localStorage.removeItem(FAV_KEY); } catch (e) { /* ignore */ }
    showToast('收藏已清空', 'ok');
    renderCurrentView();
  }
  function backToFeed() {
    state.view = 'feed';
    state.manage = false;
    state.selected.clear();
    $('#histBtn').classList.remove('active');
    $('#favBtn').classList.remove('active');
    loadFeed(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function bindViewButtons() {
    $('#histBtn').addEventListener('click', () => {
      if (state.view === 'history') { backToFeed(); return; }
      state.view = 'history';
      state.manage = false;
      state.selected.clear();
      $('#histBtn').classList.add('active');
      $('#favBtn').classList.remove('active');
      updateViewStatus('播放历史', clearHistory);
      renderViewList(viewFiltered(loadHistory()), '还没有播放记录 —— 去首页看几部，它们会出现在这里', 'history');
    });
    $('#favBtn').addEventListener('click', () => {
      if (state.view === 'favs') { backToFeed(); return; }
      state.view = 'favs';
      state.manage = false;
      state.selected.clear();
      $('#favBtn').classList.add('active');
      $('#histBtn').classList.remove('active');
      updateViewStatus('我的收藏', clearFavs);
      renderViewList(viewFiltered(loadFavs()), '还没有收藏 —— 在播放页点右上角星标收藏', 'favs');
    });
  }

  /* ---------- 搜索 ---------- */
  function bindSearch() {
    const input = $('#searchInput');
    const doSearch = () => {
      const q = input.value.trim();
      state.query = q;
      state.view = 'feed';
      // 搜索回到全局：清掉源聚焦/分类，避免只在当前源里搜导致结果少而"不准"
      state.sourceOnly = '';
      state.classId = '';
      state.classIsTop = false;
      state.className = '';
      $('#histBtn').classList.remove('active');
      $('#favBtn').classList.remove('active');
      renderChips();
      loadSourceCategories();
      loadFeed(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    $('#searchBtn').addEventListener('click', doSearch);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
  }

  /* ---------- 过滤开关（位于更新源面板） ---------- */
  function bindFilterSwitch() {
    const check = $('#filterCheck');
    if (!check) return;
    check.addEventListener('change', () => {
      state.filterOn = check.checked;
      saveFilter();
      renderFilterSwitch();
      renderSourceModal();      // 源选项与被手动标记的源、NSFW 按钮随开关即时显隐
      renderChips();
      loadSourceCategories();
      if (state.view !== 'feed') renderCurrentView(); // 历史/收藏立即按新状态过滤
      showToast(state.filterOn ? '敏感内容过滤已开启（安全模式）' : '敏感内容过滤已关闭', state.filterOn ? 'ok' : '');
      loadFeed(true);
    });
  }

  /* ---------- 加载更多 ---------- */
  function bindLoadMore() {
    if (pager) pager.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-page]');
      if (!b || b.disabled) return;
      const pg = Number(b.dataset.page);
      if (!pg || pg < 1 || pg === state.page || pg > maxClickablePage()) return;
      loadFeed(true, pg).then(() => {
        try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { /* ignore */ }
      });
    });
  }

  /* =========================================================
   * 更新源面板
   * ========================================================= */
  function renderSourceModal() {
    const body = $('#sourceBody');
    const statsBox = $('#srcStatsFixed');
    // 过滤开关开启时：敏感源选项整体隐藏（列表与统计都不出现）
    const vis = SOURCES.filter((s) => !(state.filterOn && isNsfwSource(s)));
    const pool = vis.filter((s) => !s.candidate);
    const candidates = vis.filter((s) => s.candidate);

    // 统计：总数 / 已启用 / 体检有效 / 失效 / 未体检（固定在头部，不随列表滚动）
    const enabledCount = state.enabled.filter((id) => vis.some((s) => s.id === id)).length;
    let okCount = 0, deadCount = 0, untestedCount = 0;
    vis.forEach((s) => {
      const sc = state.scanResults[s.id];
      if (sc && sc.ok) okCount++;
      else if (sc && !sc.ok) deadCount++;
      else untestedCount++;
    });
    const dead = candidates.filter((s) => state.scanResults[s.id] && !state.scanResults[s.id].ok);
    const aliveCandidates = candidates.filter((s) => !dead.includes(s));

    if (statsBox) {
      statsBox.innerHTML = '<div class="sec-title">当前源池 <span class="hint">共 ' + vis.length + ' 条 · 已启用 ' + enabledCount + '/' + CONFIG.maxActive +
        ' · 有效 ' + okCount + ' · 失效 ' + deadCount + ' · 未体检 ' + untestedCount + '</span></div>';
    }

    // 源列表按质量分降序排序（已体检的在前，未体检的保持原顺序）
    const poolSorted = pool.slice().sort((a, b) => {
      const sa = state.scanResults[a.id], sb = state.scanResults[b.id];
      if (sa && !sb) return -1;
      if (!sa && sb) return 1;
      if (sa && sb) return sourceScore(sb) - sourceScore(sa);
      return SOURCES.indexOf(a) - SOURCES.indexOf(b);
    });

    let html = poolSorted.map((s) => srcRowHtml(s)).join('');

    html += '<div class="sec-title">在线探测候选源 <span class="hint">逐个实测你当前网络的可达性，通了的可「加入源池」</span></div>';
    html += aliveCandidates.map((s) => srcRowHtml(s)).join('');

    if (dead.length) {
      html += '<details class="dead-src"><summary>失效 / 不可达源（' + dead.length + '）<span class="hint">点击展开，可勾选移除或一键清理</span></summary>' +
        dead.map((s) => srcRowHtml(s)).join('') + '</details>';
    }
    body.innerHTML = html;
    bindSrcRowEvents();
  }

  /* 一键清理失效源：移除体检结果为不可达的候选源 */
  function cleanDeadSources() {
    const dead = SOURCES.filter((s) => state.scanResults[s.id] && !state.scanResults[s.id].ok);
    if (!dead.length) { showToast('当前没有体检为失效的源', 'err'); return; }
    dead.forEach((s) => {
      delete ADAPTERS[s.id];
      const i = SOURCES.indexOf(s);
      if (i > -1) SOURCES.splice(i, 1);
      delete state.scanResults[s.id];
    });
    state.enabled = state.enabled.filter((id) => SOURCES.some((s) => s.id === id));
    saveEnabled();
    saveScanResults();
    renderSourceModal();
    renderChips();
    loadSourceCategories();
    loadFeed(true);
    showToast('已清理 ' + dead.length + ' 个失效源', 'ok');
  }

  /* 源质量综合分（0-100，越高越好）：直链 / 延迟 / 库量 / 漫剧量加权 */
  function sourceScore(r) {
    if (!r || !r.ok) return 0;
    let s = 0;
    s += r.directOk ? 20 : 0;
    s += r.latencyMs < 1500 ? 40 : (r.latencyMs < 4000 ? 30 : (r.latencyMs < 8000 ? 18 : 8));
    s += r.count > 0 ? (r.count > 100000 ? 25 : r.count > 30000 ? 20 : 12) : 0;
    s += Math.min(r.mangaCount || 0, 15);
    return Math.min(100, s);
  }

  function srcRowHtml(s) {
    const enabled = state.enabled.includes(s.id);
    const scan = state.scanResults[s.id];
    let metricsHtml = '<span>未体检</span>';
    if (scan) {
      metricsHtml = scan.ok
        ? '<span class="metric"><span class="state-dot ok"></span>延迟 <b>' + scan.latencyMs + '</b>ms</span>' +
          '<span class="metric">约 <b>' + (scan.count > 0 ? fmtCount(scan.count) : '—') + '</b> 条</span>' +
          (scan.mangaCount != null ? '<span class="metric">漫剧 <b>' + scan.mangaCount + '</b> 条</span>' : '') +
          '<span class="metric">' + (scan.directOk ? '直链可用' : '直链待测') + '</span>' +
          '<span class="metric">综合 <b style="color:' + (sourceScore(scan) >= 75 ? 'var(--green)' : sourceScore(scan) >= 50 ? 'var(--amber-2)' : 'var(--red)') + '">' + sourceScore(scan) + '</b> 分</span>'
        : '<span class="metric"><span class="state-dot bad"></span>' + esc(scan.note || '不可达') + '</span>';
    }
    // 手动 NSFW 标记按钮：仅过滤关闭时显示（开启过滤时该按钮与敏感源选项一并隐藏）
    const nsfwManualSet = Object.prototype.hasOwnProperty.call(NSFW_MANUAL, s.id);
    const nsfwBtn = state.filterOn ? '' :
      '<button class="nsfw-btn' + (isNsfwSource(s) ? ' on' : '') + '" data-nsfw="' + s.id + '" title="手动标记该源是否为敏感内容（可修正自动识别）">NSFW ' +
        (isNsfwSource(s) ? '开' : '关') + (nsfwManualSet ? ' · 手动' : '') + '</button>';
    // 移除按钮只对待被移除的自定义线路显示，与过滤开关无关（NSFW 按钮才随过滤隐藏）
    const delBtn = s.custom
      ? '<button class="nsfw-btn" data-delsrc="' + s.id + '" title="从源池移除这条手动添加的线路">移除</button>' : '';
    return '<div class="src-row" data-src="' + s.id + '">' +
      '<span class="name">' + esc(s.name) +
        '<span class="type ' + (s.type === 'api' ? 'api' : '') + '">' + (s.type === 'api' ? 'API 源' : '样片源') + '</span>' +
        (enabled ? '<span class="type" style="background:rgba(74,222,128,.12);color:var(--green)">启用中</span>' : '') +
      '</span>' +
      '<span class="desc">' + esc(s.desc) + '</span>' +
      '<span class="metrics">' + metricsHtml + nsfwBtn + delBtn +
        '<label class="switch"><input type="checkbox" data-enable="' + s.id + '"' + (enabled ? ' checked' : '') + '><span class="track"></span></label>' +
      '</span>' +
    '</div>';
  }

  function bindSrcRowEvents() {
    document.querySelectorAll('#sourceBody .src-row').forEach((row) => {
      const sid = row.dataset.src;
      row.addEventListener('click', (e) => {
        if (e.target.closest('.switch')) return; // 由 checkbox 处理
        if (e.target.closest('[data-nsfw]')) return; // 由标记按钮处理
        if (e.target.closest('[data-delsrc]')) return; // 由移除按钮处理
        const cb = row.querySelector('input[data-enable]');
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event('change'));
      });
      row.querySelector('input[data-enable]').addEventListener('change', (e) => {
        e.stopPropagation();
        toggleSource(sid, e.target.checked);
      });
      const delBtn = row.querySelector('[data-delsrc]');
      if (delBtn) delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const def = SOURCES.find((s) => s.id === sid);
        if (!def) return;
        window.__CUSTOM_REMOVE__(sid);
        state.enabled = state.enabled.filter((x) => x !== sid);
        saveEnabled();
        delete state.scanResults[sid];
        saveScanResults();
        renderSourceModal();
        renderChips();
        loadSourceCategories();
        if (state.view !== 'feed') renderCurrentView();
        showToast('已移除手动线路「' + def.name + '」', 'ok');
      });
      const nsfwBtn = row.querySelector('[data-nsfw]');
      if (nsfwBtn) nsfwBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const def = SOURCES.find((s) => s.id === sid);
        if (!def) return;
        // 手动添加的线路：直接改自身 NSFW 字段并同步线路名前缀（🔞），不叠加全局手动标记
        if (def.custom && typeof window.__CUSTOM_SET_NSFW__ === 'function') {
          const nextOn = !isNsfwSource(def);
          delete NSFW_MANUAL[sid];
          saveNsfwManual();
          window.__CUSTOM_SET_NSFW__(sid, nextOn);
          renderSourceModal();
          renderChips();
          loadSourceCategories();
          if (state.view !== 'feed') renderCurrentView();
          showToast('已将「' + def.name + '」标记为' + (nextOn ? 'NSFW（名称加 🔞，过滤开启时不显示）' : '正常线路'), 'ok');
          return;
        }
        // 手动标记优先于自动识别：已敏感则改为正常，反之标记为敏感
        NSFW_MANUAL[sid] = !isNsfwSource(def);
        saveNsfwManual();
        renderSourceModal();
        renderChips();
        loadSourceCategories();
        if (state.view !== 'feed') renderCurrentView(); // 历史/收藏按新标记即时重新过滤
        showToast('已将「' + def.name + '」手动标记为' + (NSFW_MANUAL[sid] ? '敏感（过滤开启时不显示）' : '正常（过滤开启时保留）'), 'ok');
      });
    });
  }

  function toggleSource(sid, on) {
    const def = SOURCES.find((s) => s.id === sid);
    if (!def) return;
    if (on) {
      if (state.enabled.includes(sid)) return;
      if (state.enabled.length >= CONFIG.maxActive) {
        showToast('最多同时启用 ' + CONFIG.maxActive + ' 条源，请先停用一个', 'err');
        renderSourceModal();
        return;
      }
      state.enabled.push(sid);
    } else {
      state.enabled = state.enabled.filter((id) => id !== sid);
    }
    saveEnabled();
    renderSourceModal();
    loadSourceCategories();
  }

  /* 扫描体检 */
  /* 漫剧内容量测试：并行拉前 2 页浏览列表，统计分类/片名含「漫剧」的条数（越多漫剧供给越足） */
  async function testMangaCount(s) {
    try {
      const LIMIT = 50;
      const jobs = [];
      for (let p = 1; p <= 2; p++) {
        const u = s.api + (s.api.includes('?') ? '&' : '?') + 'ac=videolist&pg=' + p + '&limit=' + LIMIT;
        const ad = ADAPTERS[s.id] || {};
        jobs.push(siteFetch({ direct: ad._direct }, u, 8000).then((r) => r.json()).catch(() => null));
      }
      const ress = await Promise.all(jobs);
      let n = 0;
      for (const j of ress) {
        if (!j || !Array.isArray(j.list)) continue;
        for (const v of j.list) {
          const cn = String(v.type_name || v.vod_class || '') + ' ' + String(v.vod_name || '');
          if (/漫剧/.test(cn)) n++;
        }
      }
      return n;
    } catch (e) { return 0; }
  }

  async function scanAll() {
    const body = $('#sourceBody');
    const btn = $('#scanAllBtn');
    btn.disabled = true;
    btn.textContent = '体检中…';
    const order = SOURCES.slice();
    for (const s of order) {
      const row = body.querySelector('.src-row[data-src="' + s.id + '"] .metrics');
      if (row) row.innerHTML = '<span class="metric"><span class="state-dot scan"></span>正在体检…</span>';
      const adapter = ADAPTERS[s.id];
      const result = adapter
        ? await adapter.test().catch(() => ({ ok: false, latencyMs: -1, count: 0, directOk: false, note: '体检失败' }))
        : { ok: false, latencyMs: -1, count: 0, directOk: false, note: '无适配器' };
      // 漫剧内容量测试（仅采集站源）：浏览列表统计「漫剧」条数，越多越好
      if (result.ok && s.type === 'api' && s.api) {
        const mc = await testMangaCount(s);
        if (mc >= 0) result.mangaCount = mc;
      }
      state.scanResults[s.id] = result;
      saveScanResults();
      // 更新该行
      const rowEl = body.querySelector('.src-row[data-src="' + s.id + '"]');
      if (rowEl) {
        rowEl.outerHTML = srcRowHtml(SOURCES.find((x) => x.id === s.id));
      }
    }
    bindSrcRowEvents();
    // 体检完成：整体重渲染（统计数字刷新 + 失效源归入折叠分区）
    renderSourceModal();
    btn.disabled = false;
    btn.textContent = '扫描体检全部源';
    showToast('体检完成：可用源已按结果排序，可「一键用最优组合」', 'ok');
    // 自动勾选最优组合（仅提示，不强制）
    const best = bestCombo();
    if (best.length) showToast('推荐组合：' + best.map((id) => SOURCES.find((s) => s.id === id).name).join(' / '), 'ok');
  }

  function bestCombo() {
    return SOURCES
      .filter((s) => state.scanResults[s.id]?.ok)
      .sort((a, b) => {
        const ra = state.scanResults[a.id];
        const rb = state.scanResults[b.id];
        const score = (r) => (r.directOk ? 0 : 1000) + r.latencyMs + (r.count > 0 ? 0 : 2000) - (r.mangaCount || 0) * 3;
        return score(ra) - score(rb);
      })
      .slice(0, CONFIG.maxActive)
      .map((s) => s.id);
  }

  /* 一键最优组合 */
  function applyBest() {
    const best = bestCombo();
    if (!best.length) {
      showToast('当前没有可用源，请先「扫描体检全部源」', 'err');
      return;
    }
    state.enabled = best;
    saveEnabled();
    renderSourceModal();
    showToast('已切换到体检最优组合：' + best.map((id) => SOURCES.find((s) => s.id === id).name).join(' / '), 'ok');
  }

  /* 应用并刷新 */
  function applySources() {
    if (!state.enabled.length) {
      showToast('至少启用一条源', 'err');
      return;
    }
    $('#sourceModal').classList.remove('open');
    loadSourceCategories();
    loadFeed(true);
    showToast('已应用源配置，内容已刷新', 'ok');
  }

  function bindSourceModal() {
    $('#openSourcesBtn').addEventListener('click', () => {
      renderSourceModal();
      renderFilterSwitch();
      $('#sourceModal').classList.add('open');
    });
    $('#closeSourcesBtn').addEventListener('click', () => $('#sourceModal').classList.remove('open'));
    $('#sourceModal').addEventListener('click', (e) => { if (e.target === $('#sourceModal')) $('#sourceModal').classList.remove('open'); });
    $('#scanAllBtn').addEventListener('click', scanAll);
    $('#cleanDeadBtn').addEventListener('click', cleanDeadSources);
    $('#bestComboBtn').addEventListener('click', applyBest);
    $('#applySourcesBtn').addEventListener('click', applySources);
    $('#loadCustomConfigBtn').addEventListener('click', async () => {
      const url = $('#customConfigUrl').value.trim();
      if (!url) { showToast('先粘贴配置地址', 'err'); return; }
      const btn = $('#loadCustomConfigBtn');
      btn.disabled = true; btn.textContent = '加载中…';
      try {
        const res = await window.__LUNA_RELOAD__(url);
        if (res && res.kind === 'm3u') {
          showToast('已更新：注册 ' + res.count + ' 个直播源（默认不启用）');
        } else {
          showToast('已更新：注册 ' + res + ' 个采集站');
        }
        renderSourceModal();
        renderChips();
      } catch (e) {
        showToast('配置加载失败：' + (e && e.message ? e.message : '网络错误'), 'err');
      } finally {
        btn.disabled = false; btn.textContent = '加载并更新源';
      }
    });
    // 手动添加单条线路：苹果CMS 采集接口 / m3u 播放列表 / m3u8 直链
    $('#addSrcBtn').addEventListener('click', () => {
      const name = $('#asName').value.trim();
      const type = $('#asType').value;
      const url = $('#asUrl').value.trim();
      const nsfw = $('#asNsfw').checked;
      if (!name) { showToast('先填写线路名称', 'err'); return; }
      if (!/^https?:\/\//i.test(url)) { showToast('线路地址需以 http:// 或 https:// 开头', 'err'); return; }
      if (type !== 'api' && !/\.(m3u8?)(\?|$)/i.test(url)) { showToast('播放列表 / 直链地址应以 .m3u 或 .m3u8 结尾', 'err'); return; }
      const id = window.__CUSTOM_ADD__({ name, type, url, nsfw });
      if (!id) { showToast('这条线路已在源池中，无需重复添加', 'err'); return; }
      $('#asName').value = ''; $('#asUrl').value = ''; $('#asNsfw').checked = false;
      renderSourceModal();
      renderChips();
      loadSourceCategories();
      renderFilterSwitch();
      showToast('已加入源池「' + name + '」' + (nsfw ? '（已标 NSFW，名带 🔞）' : '') + '，到下方列表勾选启用即可');
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#sourceModal').classList.remove('open'); });

    // 自定义配置源更新完成后：清理失效源的状态（启用列表/聚焦/分页/体检缓存）并重渲染
    window.__LUNA_RELOADED__ = function () {
      state.enabled = state.enabled.filter((id) => SOURCES.some((s) => s.id === id));
      if (state.sourceOnly && !SOURCES.some((s) => s.id === state.sourceOnly)) state.sourceOnly = '';
      state.classId = '';
      state.classIsTop = false;
      state.className = '';
      state.pages = {};
      state.scanResults = {};
      state.items = [];
      state.seenKeys.clear();
      saveEnabled();
      renderSourceModal();
      renderChips();
      loadSourceCategories();
      loadFeed(true);
    };
    $('#exportBtn').addEventListener('click', exportData);
    $('#importBtn').addEventListener('click', () => importData($('#importBox').value.trim()));
    $('#importFileBtn').addEventListener('click', () => $('#importFile').click());
    $('#importFile').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => { importData(String(rd.result || '')); e.target.value = ''; };
      rd.onerror = () => { showToast('文件读取失败', 'err'); e.target.value = ''; };
      rd.readAsText(f);
    });
  }

  /* ---------- 数据备份 / 恢复 ---------- */
  function exportData() {
    let favs = {};
    try { favs = JSON.parse(localStorage.getItem(FAV_KEY) || '{}'); } catch (e) { /* ignore */ }
    let configUrl = '';
    try { configUrl = localStorage.getItem('tideflow_config_url_v1') || ''; } catch (e) { /* ignore */ }
    const data = {
      app: 'tideflow',
      version: CONFIG.version,
      exportedAt: new Date().toISOString(),
      history: loadHistory(),
      favs: favs,
      sources: state.enabled,
      filterOn: state.filterOn,
      nsfwManual: NSFW_MANUAL,
      customSources: loadCustomSources(),
      configUrl: configUrl,
    };
    const json = JSON.stringify(data, null, 2);
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '潮汐TIDEFLOW-备份-v' + CONFIG.version + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      showToast('备份文件已开始下载（历史 ' + data.history.length + ' · 收藏 ' + Object.keys(favs).length + ' · 源 ' + data.sources.length + '）', 'ok');
    } catch (e) {
      showToast('导出失败：' + e.message, 'err');
    }
  }
  function importData(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { showToast('导入失败：不是有效的 JSON', 'err'); return; }
    if (!d || typeof d !== 'object' || !Array.isArray(d.history) || typeof d.favs !== 'object') {
      showToast('导入失败：不是潮汐备份文件（缺少 history/favs 字段）', 'err');
      return;
    }
    try {
      localStorage.setItem(HIST_KEY, JSON.stringify(d.history.slice(0, HIST_LIMIT)));
      const favs = {};
      Object.keys(d.favs).forEach((k) => { if (d.favs[k] && d.favs[k].key) favs[k] = d.favs[k]; });
      const fkeys = Object.keys(favs);
      if (fkeys.length > FAV_LIMIT) fkeys.slice(0, fkeys.length - FAV_LIMIT).forEach((k) => delete favs[k]);
      localStorage.setItem(FAV_KEY, JSON.stringify(favs));
      // 先恢复手动添加的线路，再校验启用列表，否则自定义源 id 会被当成无效源丢掉
      if (Array.isArray(d.customSources)) {
        saveCustomSources(d.customSources);
        if (typeof window.__CUSTOM_LOAD_ALL__ === 'function') window.__CUSTOM_LOAD_ALL__();
      }
      if (Array.isArray(d.sources)) {
        const valid = d.sources.filter((id) => SOURCES.some((s) => s.id === id));
        if (valid.length) { state.enabled = valid.slice(0, CONFIG.maxActive); saveEnabled(); }
      }
      if (typeof d.filterOn === 'boolean') { state.filterOn = d.filterOn; saveFilter(); }
      if (d.nsfwManual && typeof d.nsfwManual === 'object') {
        NSFW_MANUAL = d.nsfwManual;
        saveNsfwManual();
      }
      if (d.configUrl) { try { localStorage.setItem('tideflow_config_url_v1', d.configUrl); } catch (e) { /* ignore */ } }
      showToast('备份已导入，正在刷新…', 'ok');
      setTimeout(() => location.reload(), 900);
    } catch (e) { showToast('导入失败：' + e.message, 'err'); }
  }

  /* ---------- 工具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escAttr(s) { return esc(s); }
  function fmtCount(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(1) + ' 万';
    if (n >= 1e4) return (n / 1e4).toFixed(1) + ' 万';
    return String(n);
  }

  /* ---------- 初始化 ---------- */
  async function init() {
    loadBoards();
    /* 版本提示：本地记录版本与当前不一致时，显示更新提示条（不自动跳转，避免平台剥 query 造成循环） */
    try {
      const savedVer = localStorage.getItem('tideflow_ver_v1');
      if (savedVer && savedVer !== CONFIG.version) {
        showVersionBanner(savedVer, CONFIG.version);
      } else {
        localStorage.setItem('tideflow_ver_v1', CONFIG.version);
      }
    } catch (e) { /* ignore */ }
    try { sessionStorage.removeItem('tideflow_nav_from_home'); } catch (e) { /* ignore */ } // 回到首页即失效
    renderChips();
    renderFilterSwitch();
    bindSearch();
    bindFilterSwitch();
    bindLoadMore();
    bindSourceModal();
    bindViewButtons();

    // 从播放页后退回来：恢复上次的搜索词 / 选中源 / 分类，避免整页重来
    homeSnap = readHomeState();
    if (homeSnap) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ } }
    let q = '';
    if (homeSnap) {
      state.query = homeSnap.q || '';
      state.sourceOnly = homeSnap.sourceOnly || '';
      state.classId = homeSnap.classId || '';
      state.classIsTop = !!homeSnap.classIsTop;
      state.className = homeSnap.className || '';
      q = state.query;
    } else {
      // 支持 #q= 直达搜索（部署平台会剥掉 ?query，改用 hash）
      q = new URLSearchParams(location.search).get('q');
      if (!q && location.hash) {
        q = new URLSearchParams(location.hash.slice(1)).get('q');
      }
    }
    if (q) {
      state.query = q;
      $('#searchInput').value = q;
    }

    // 等待 LunaTV 子站注册完成，再首次加载
    if (window.__LUNA_READY__) {
      showToast('正在探测 LunaTV 自动更新源…');
      await window.__LUNA_READY__;
      // 恢复用户上次启用的源：以保存列表为准，不在的不补，避免 NASA 抢占自选源位置
      try {
        const saved = JSON.parse(localStorage.getItem(CONFIG.storeKey) || '[]');
        if (saved && saved.length) {
          const valid = saved.filter((id) => SOURCES.some((s) => s.id === id));
          if (valid.length) state.enabled = valid.slice(0, CONFIG.maxActive);
        }
      } catch (e) { /* ignore */ }
      // 新用户/从未配过才自动补最快的两个 luna
      if (!state.enabled.some((id) => id.indexOf('luna:') === 0)) {
        const fast = (window.__LUNA_FAST__ || []).slice(0, 2);
        state.enabled = [...state.enabled, ...fast].slice(0, CONFIG.maxActive);
      }
      saveEnabled();
      restoreScanResults();
      renderChips();
      renderCatChips();
      loadSourceCategories();
    }
    renderCatChips();
    if (homeSnap) renderChips();
    if (homeSnap && homeSnap.view === 'history') {
      $('#histBtn').click();
    } else if (homeSnap && homeSnap.view === 'favs') {
      $('#favBtn').click();
    } else {
      await loadFeed(true, (homeSnap && homeSnap.page) || 1);
    }
    // 内容到位后回到原来的滚动位置：临时关掉全局平滑滚动，避免肉眼可见的“慢慢滚下去”
    if (homeSnap && homeSnap.y > 0) {
      const y = homeSnap.y;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const root = document.documentElement;
        const old = root.style.scrollBehavior;
        root.style.scrollBehavior = 'auto';
        window.scrollTo(0, y);
        requestAnimationFrame(() => { root.style.scrollBehavior = old; });
      }));
    }
  }

  // 清掉历史版本可能残留的 #play，避免刷新后地址栏看起来还在播放
  try {
    if (location.hash === '#play') history.replaceState(null, '', location.pathname + location.search);
  } catch (e) { /* ignore */ }

  document.addEventListener('DOMContentLoaded', init);
  // 只用 pagehide：beforeunload 监听会让浏览器放弃往返缓存（bfcache），退回来就得整页重载
  window.addEventListener('pagehide', saveHomeState);
})();
