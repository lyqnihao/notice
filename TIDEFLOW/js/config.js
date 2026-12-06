/* =========================================================
 * 潮汐 TIDEFLOW · 全局配置
 * 普通视频聚合站：多源聚合 / 搜索 / 分类 / 直链播放 / 内容过滤
 * ========================================================= */
const CONFIG = {
  name: '潮汐 TIDEFLOW',
  slogan: '全网免费视频聚合 · 直链播放 · 零广告',
  version: '1.5.2',
  maxActive: 5,                // 同时启用的源上限（高速通道）
  storeKey: 'tideflow_sources_v1',
  filterKey: 'tideflow_filter_v1',
  currentKey: 'tideflow_current_v1',
  requestTimeout: 10000,

  /* ---------- 首页榜单（豆瓣公开榜单，运行时动态拉取） ----------
   * 豆瓣接口没有 CORS 头、海报有防盗链，浏览器不能直连，统一走中转代理。
   * 改这里一处，所有部署的榜单内容自动同步；代理不可用时回落到本地 data/boards.json。
   */
  boardsProxy: 'https://lunatvcon.lyqnihao.dpdns.org/?url=',
  boardsTimeout: 8000,
  boardsLocal: 'data/boards.json',
  boards: [
    { id: 'hot_movie', name: '热门电影', type: 'movie', tag: '热门' },
    { id: 'hot_tv', name: '热门剧集', type: 'tv', tag: '热门' },
    { id: 'hot_show', name: '热门综艺', type: 'tv', tag: '综艺' },
    { id: 'hot_anime', name: '热门动漫', type: 'movie', tag: '动画' }
  ],
  boardsLimit: 20,
};

/* 历史 / 收藏 / 集数保存上限（localStorage 约 5MB，200 条 × 每条约 100 集在安全区间） */
const HIST_LIMIT = 200;
const FAV_LIMIT = 200;
const EP_LIMIT = 100;

/* ---------- 内容安全过滤（安全模式，默认开启） ---------- */
const FILTER_KEYWORDS = [
  // 拉丁词：按单词边界匹配
  'porn', 'xxx', 'nsfw', 'adult', 'erotic', 'erotica', 'hentai',
  'sex', 'sexual', 'nude', 'naked', 'topless', 'bikini',
  // 中文：直接包含匹配
  '成人', '色情', '情色', '淫', '露点', '性爱', '裸体', '三级片', '18禁', 'av',
  '麻豆', '果冻', '91', '果豆', '蜜桃', '淫媒', '情欲', '约炮', '萝莉', '迷奸', '偷情'
].map((k) => k.toLowerCase());

const FILTER_SOURCE_HINT = /[🔞😈]|91md|麻豆|成人|情色|果冻|果豆|蜜桃|淫|av|xing|sex/i;

/* 手动 NSFW 标记（源 id -> true 敏感 / false 正常）：优先于自动识别，用于修正误判 */
let NSFW_MANUAL = {};

/* 是否为敏感源（安全模式过滤对象）：手动标记优先，其次源定义显式标记 nsfw，最后源名命中关键词 */
function isNsfwSource(def) {
  if (!def) return false;
  if (Object.prototype.hasOwnProperty.call(NSFW_MANUAL, def.id)) return !!NSFW_MANUAL[def.id];
  return !!(def.nsfw || (def.name && FILTER_SOURCE_HINT.test(def.name)));
}

/* ---------- 推广 / 广告条目过滤（数据层） ---------- */
const PROMO_KEYWORDS = [
  '广告', '推广', '赞助', 'Sponsored', 'Promo', 'Casino', 'Betting',
  '澳门', '新葡京', '博彩', '抽奖', '中奖', '返利'
].map((k) => k.toLowerCase());

/* ---------- 分类体系 ---------- */
const CATEGORIES = ['全部', '太空', '地球', '科学', '技术', '动画', '自然', '科幻', '历史', '短片', '测试样片'];

/* NASA 关键词 → 分类推断 */
const NASA_CATEGORY_MAP = {
  '太空': ['space', 'iss', 'mars', 'moon', 'launch', 'rocket', 'orbit', 'satellite', 'sun', 'solar',
          'galaxy', 'universe', 'star', 'comet', 'asteroid', 'telescope', 'nasa', 'astronaut', 'jupiter', 'saturn'],
  '地球': ['earth', 'climate', 'weather', 'ocean', 'hurricane', 'atmosphere', 'globe', 'terrain', 'ice'],
  '科学': ['science', 'research', 'experiment', 'lab', 'physics', 'gravity', 'biology', 'chemistry', 'data', 'study'],
  '技术': ['technology', 'engineering', 'test', 'software', 'hardware', 'robotics', 'computer', '3d print', 'drone'],
  '历史': ['history', 'heritage', 'archive', 'apollo', 'anniversary', 'legacy'],
  '自然': ['wildlife', 'animal', 'nature', 'forest', 'ecosystem'],
};

/* ---------- 工具函数 ---------- */
function fetchWithTimeout(url, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout || CONFIG.requestTimeout);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function escapeReg(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* 是否命中敏感内容：源名 / 标题 / 标签 / 描述 任一命中即过滤 */
/* 条目所属源定义：优先 sourceId，其次按来源名反查（兼容历史/收藏里的老记录） */
function findSourceDefOf(item) {
  if (!item || typeof SOURCES === 'undefined' || !Array.isArray(SOURCES)) return null;
  if (item.sourceId) {
    const d = SOURCES.find((s) => s.id === item.sourceId);
    if (d) return d;
  }
  const nm = item.source ? String(item.source).trim() : '';
  if (!nm) return null;
  // 历史记录里的旧名可能带 🔞 或「直播 · 」等前缀，双重归一后再比对，避免改名后认不出所属源
  const forms = [nm, nm.replace(/^🔞\s*/, '')];
  const shorts = forms.map((x) => x.replace(/^[^·]{1,8} · /, ''));
  for (const f of forms) {
    const d = SOURCES.find((s) => s.name === f) || SOURCES.find((s) => s.name.replace(/^🔞\s*/, '') === f);
    if (d) return d;
  }
  for (const sh of shorts) {
    const d = SOURCES.find((s) => s.name.replace(/^[^·]{1,8} · /, '').replace(/^🔞\s*/, '') === sh);
    if (d) return d;
  }
  return null;
}

function isFilteredContent(item) {
  if (item && item.nsfw) return true; // 条目自带敏感标记
  // 关键：按所属源定义判定（含用户手动 NSFW 标记），修复历史/收藏等离线记录漏过滤
  const def = findSourceDefOf(item);
  if (def) {
    // 已能定位到源定义时以其为唯一准绳：线路改名 / 关掉 NSFW 后，历史里的旧 🔞 名不该继续造成过滤
    if (isNsfwSource(def)) return true;
  } else {
    if (item.sourceId && FILTER_SOURCE_HINT.test(item.sourceId)) return true;
    if (item.source && FILTER_SOURCE_HINT.test(item.source)) return true;
  }
  const hay = [item.title, item.desc, (item.tags || []).join(' '), (item.categories || []).join(' ')]
    .join(' ').toLowerCase();
  for (const k of FILTER_KEYWORDS) {
    if (/^[\x00-\x7f]+$/.test(k)) {
      if (new RegExp('\\b' + escapeReg(k) + '\\b').test(hay)) return true;
    } else if (hay.includes(k)) {
      return true;
    }
  }
  return false;
}

/* 是否命中推广条目 */
function isPromoContent(item) {
  const hay = [item.title, (item.tags || []).join(' ')].join(' ').toLowerCase();
  return PROMO_KEYWORDS.some((k) => hay.includes(k));
}

/* 从标题/标签推断分类（兜底） */
function inferCategory(item, fallback) {
  if (item.categories && item.categories.length) return item.categories;
  const hay = [item.title, (item.tags || []).join(' ')].join(' ').toLowerCase();
  const out = [];
  for (const [cat, words] of Object.entries(NASA_CATEGORY_MAP)) {
    if (words.some((w) => hay.includes(w))) out.push(cat);
  }
  return out.length ? out : (fallback ? [fallback] : ['短片']);
}

/* 秒数 → mm:ss */
function fmtDur(sec) {
  if (!sec) return '';
  const s = Math.round(sec);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
