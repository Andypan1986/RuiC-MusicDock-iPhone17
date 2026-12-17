/* MusicDock Apple-style iPhone 17 Dashboard Frontend
 * 原生 ES Module / Vanilla JS，无构建依赖；所有文本走 textContent 防止 XSS。
 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ACTIVE_STATES = new Set(["queued", "resolving", "downloading", "tagging"]);
const PLAY_MODES = [
  { key: "repeat-all", label: "列表循环", icon: "repeat" },
  { key: "shuffle", label: "随机播放", icon: "shuffle" },
  { key: "repeat-one", label: "单曲循环", icon: "repeat-one" },
  { key: "order", label: "顺序播放", icon: "order" },
];
const PLAYLIST_STYLES = [
  { key: "rose", label: "绯红" },
  { key: "ocean", label: "海蓝" },
  { key: "amber", label: "琥珀" },
  { key: "emerald", label: "翠绿" },
  { key: "sunset", label: "日落" },
  { key: "graphite", label: "石墨" },
];
const SOURCE_WEIGHT = {
  netease: 9,
  kuwo: 8,
  qq: 7,
  kugou: 7,
  audius: 5,
  ccmixter: 5,
  wikimedia: 5,
  jamendo: 4,
  fma: 4,
  internetarchive: 3,
  "5sing": 2,
};
const LOW_PRIORITY_WORDS = ["伴奏", "翻唱", "原唱", "cover", "karaoke", "ktv", "纯音乐"];

const state = {
  view: "home",
  theme: localStorage.getItem("musicdock.theme") || "auto",
  sources: [],
  enabled: new Set(),
  quality: localStorage.getItem("musicdock.quality") || "lossless",
  results: new Map(),
  order: [],
  selectedSearch: new Set(),
  search: { active: false, done: false, keyword: "", total: 0, status: {} },
  searchSource: null,

  library: [],
  libraryStats: { count: 0, size: 0, lossless_count: 0, favorites_count: 0, playlists_count: 0 },
  libraryTab: "all",
  libraryFilter: "",
  librarySelectMode: false,
  selectedLibrary: new Set(),

  playlists: [],
  activePlaylistId: null, // number | "favorites" | null
  activePlaylistDetail: null,

  queue: { active: [], recent: [] },
  ringtones: { items: [], dir: "", ffmpeg: false },
  settings: null,
  itunesStatus: null,
  network: null,

  // 多用户与管理员状态
  user: null,
  isGuest: true,
  isAdmin: false,
  adminUsers: [],
  libraryUids: new Set(),
  eventSource: null,
  autoPlayUidOnDownload: null,

  // Dashboard 入场动效状态（动画结束后保持稳定不重播）
  dashboardAnim: {
    played: false,
    timers: [],
    lastTrendKey: "",
  },

  // 播放引擎状态（支持锁屏与熄屏持续播放）
  player: {
    queue: [],
    index: -1,
    current: null,
    mode: localStorage.getItem("musicdock.playmode") || "repeat-all",
    npTab: "artwork",
    npOpen: false,
    lyrics: { lines: [], active: -1, token: 0 },
    isSeeking: false,
    userPaused: false,
    autoResumeAttempts: 0,
    lastResumeTryAt: 0,
    lastPosStateAt: 0,
    resumeTimer: null,
  },
};

/* ---------- 基础工具 ---------- */

function icon(name, cls = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (cls) svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "style") node.setAttribute("style", v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === "checked") node.checked = v;
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function fmtDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function fmtBytes(bytes) {
  const v = Number(bytes) || 0;
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2)} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${v} B`;
}

function fmtSpeed(bps) {
  const v = Number(bps) || 0;
  return v > 0 ? `${(v / 1024 / 1024).toFixed(1)} MB/s` : "";
}

function safeColor(v) {
  return /^#[0-9a-f]{3,8}$/i.test(v || "") ? v : "#fa243c";
}

function isStandalone() {
  return (
    window.navigator.standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}

function isIOS() {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function playModeMeta(modeKey = state.player.mode) {
  return PLAY_MODES.find((m) => m.key === modeKey) || PLAY_MODES[0];
}

function sourceMeta(key) {
  return (
    state.sources.find((s) => s.key === key) || {
      key,
      name: key,
      short: key,
      accent: "#fa243c",
    }
  );
}

function toast(title, message = "", kind = "info", timeout = 3600) {
  const box = $("#toasts");
  const node = el(
    "div",
    { class: `toast ${kind === "error" ? "is-error" : kind === "success" ? "is-success" : ""}` },
    el("strong", { text: title }),
    message ? el("p", { text: message }) : null
  );
  box.prepend(node);
  while (box.children.length > 3) box.lastElementChild.remove();
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transform = "translateY(-10px) scale(0.96)";
    node.style.transition = "opacity 180ms ease, transform 180ms ease";
    setTimeout(() => node.remove(), 200);
  }, timeout);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const detail =
      typeof payload.detail === "string" ? payload.detail : `请求失败 (${res.status})`;
    throw new Error(detail);
  }
  return payload;
}

function trackCoverUrl(track) {
  if (!track) return "";
  if (track.kind === "library" || track.id) {
    return `/api/library/${track.id}/cover?inline=1`;
  }
  return track.cover_url || "";
}

function buildArtNode(src, fallbackIcon = "library", styleClass = "style-rose") {
  const wrap = el("div", { class: `art-fallback ${styleClass}` }, icon(fallbackIcon));
  if (!src) return wrap;
  const img = el("img", { src, alt: "", loading: "lazy" });
  img.addEventListener("error", () => {
    img.replaceWith(wrap);
  });
  return img;
}

function buildPlaylistCoverNode(playlist) {
  const covers = playlist.covers || [];
  const styleCls = `style-${playlist.cover_style || "rose"}`;
  if (playlist.id === "favorites") {
    return el("div", { class: "art-fallback style-rose" }, icon("heart-fill"));
  }
  if (covers.length >= 4) {
    const grid = el("div", { class: "collage-2x2" });
    for (const url of covers.slice(0, 4)) {
      grid.append(buildArtNode(url, "library", styleCls));
    }
    return grid;
  }
  if (covers.length >= 1) {
    return buildArtNode(covers[0], "playlists", styleCls);
  }
  return el("div", { class: `art-fallback ${styleCls}` }, icon("playlists"));
}

/* ---------- 启动与初始化 ---------- */

async function ensureAuthenticated() {
  try {
    const status = await api("/api/auth/status");
    if (!status.enabled || status.authenticated) {
      $("#lockScreen").hidden = true;
      return true;
    }
  } catch {
    return true;
  }
  $("#lockScreen").hidden = false;
  return new Promise((resolve) => {
    const form = $("#lockForm");
    const input = $("#lockPassword");
    const errEl = $("#lockError");
    const btn = $("#lockSubmit");
    setTimeout(() => input.focus(), 60);
    const onSubmit = async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      btn.disabled = true;
      btn.textContent = "验证中…";
      try {
        await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ password: input.value }),
        });
        input.value = "";
        $("#lockScreen").hidden = true;
        form.removeEventListener("submit", onSubmit);
        resolve(true);
      } catch (err) {
        errEl.textContent = err.message || "密码不正确";
        errEl.hidden = false;
        input.select();
      } finally {
        btn.disabled = false;
        btn.textContent = "解锁进入";
      }
    };
    form.addEventListener("submit", onSubmit);
  });
}

/* ---------- 《黄帝内经》十二时辰 · 五色主题引擎 ---------- */

const WUXING_THEMES = {
  qing: { key: "qing", name: "青", element: "木", hours: "寅卯辰", lightBg: "#eff7f5", darkBg: "#000a09", rgb: "45, 212, 191" },
  chi:  { key: "chi",  name: "赤", element: "火", hours: "巳午",   lightBg: "#faf3f4", darkBg: "#090203", rgb: "255, 55, 95" },
  huang:{ key: "huang",name: "黄", element: "土", hours: "未申",   lightBg: "#faf6ee", darkBg: "#090701", rgb: "255, 184, 48" },
  bai:  { key: "bai",  name: "白", element: "金", hours: "酉戌",   lightBg: "#f4f6f8", darkBg: "#050608", rgb: "226, 232, 240" },
  hei:  { key: "hei",  name: "黑", element: "水", hours: "亥子丑", lightBg: "#eef2f7", darkBg: "#000000", rgb: "125, 168, 232" },
};

const SHICHEN_MAP = [
  { name: "子时", color: "hei",   hours: [23, 0] },
  { name: "丑时", color: "hei",   hours: [1, 2] },
  { name: "寅时", color: "qing",  hours: [3, 4] },
  { name: "卯时", color: "qing",  hours: [5, 6] },
  { name: "辰时", color: "qing",  hours: [7, 8] },
  { name: "巳时", color: "chi",   hours: [9, 10] },
  { name: "午时", color: "chi",   hours: [11, 12] },
  { name: "未时", color: "huang", hours: [13, 14] },
  { name: "申时", color: "huang", hours: [15, 16] },
  { name: "酉时", color: "bai",   hours: [17, 18] },
  { name: "戌时", color: "bai",   hours: [19, 20] },
  { name: "亥时", color: "hei",   hours: [21, 22] },
];

let deferredInstallPrompt = null;
state.wuxing = localStorage.getItem("cloudmusic.wuxing") || "auto";

function getCurrentShichen() {
  const h = new Date().getHours();
  return SHICHEN_MAP.find((s) => s.hours.includes(h)) || SHICHEN_MAP[6];
}

function resolveWuxingKey() {
  if (state.wuxing && state.wuxing !== "auto" && WUXING_THEMES[state.wuxing]) {
    return state.wuxing;
  }
  return getCurrentShichen().color;
}

/* ---------- 图标微动效 & 菜单圆角高亮滑动底块引擎 ---------- */

function pulseIcon(node, cls = "icon-spin-pop", duration = 480) {
  if (!node) return;
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
  setTimeout(() => node.classList.remove(cls), duration);
}

function flashAddedIcon(btn, restoreIconName, restoreText = null) {
  if (!btn) return;
  clearTimeout(btn._flashTimer);
  btn.classList.add("is-added-pop");
  if (restoreText !== null) {
    btn.replaceChildren(icon("check"), el("span", { text: "已加入" }));
  } else {
    btn.replaceChildren(icon("check"));
  }
  btn._flashTimer = setTimeout(() => {
    btn.classList.remove("is-added-pop");
    if (restoreText !== null) {
      btn.replaceChildren(icon(restoreIconName), document.createTextNode(restoreText));
    } else {
      btn.replaceChildren(icon(restoreIconName));
    }
  }, 950);
}

function syncSlidingPill(container, itemSelector, pillEl, animate = true) {
  if (!container || !pillEl) return;
  const active = container.querySelector(`${itemSelector}.is-active`);
  if (!active) {
    pillEl.classList.remove("is-ready");
    return;
  }
  const cRect = container.getBoundingClientRect();
  const aRect = active.getBoundingClientRect();
  if (cRect.width === 0 || cRect.height === 0 || aRect.width === 0 || aRect.height === 0) {
    return;
  }
  const useOffset = active.offsetParent === container;
  const x = useOffset ? active.offsetLeft : aRect.left - cRect.left - container.clientLeft;
  const y = useOffset ? active.offsetTop : aRect.top - cRect.top - container.clientTop;
  const w = useOffset ? active.offsetWidth : aRect.width;
  const h = useOffset ? active.offsetHeight : aRect.height;

  const isFirst = !pillEl.classList.contains("is-ready");
  if (!animate || isFirst) {
    pillEl.classList.add("no-transition");
    pillEl.style.width = `${w.toFixed(1)}px`;
    pillEl.style.height = `${h.toFixed(1)}px`;
    pillEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    void pillEl.offsetWidth;
    pillEl.classList.add("is-ready");
    requestAnimationFrame(() => pillEl.classList.remove("no-transition"));
  } else {
    pillEl.style.width = `${w.toFixed(1)}px`;
    pillEl.style.height = `${h.toFixed(1)}px`;
    pillEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  }
}

function ensureSegmentedPill(container) {
  if (!container) return null;
  container.classList.add("has-sliding-pill");
  let pill = container.querySelector(":scope > .seg-sliding-pill");
  if (!pill) {
    pill = el("span", { class: "seg-sliding-pill", "aria-hidden": "true" });
    container.prepend(pill);
  }
  return pill;
}

function syncSegmentedPill(container, animate = true) {
  if (!container) return;
  const pill = ensureSegmentedPill(container);
  syncSlidingPill(container, ".seg-btn", pill, animate);
}

function syncAllNavPills(animate = true) {
  syncSlidingPill($("#mainTabbar"), ".tab-item", $("#tabbarSlidingPill"), animate);
  syncSlidingPill($("#sidebarNav"), ".nav-item", $("#sidebarSlidingPill"), animate);
  syncSegmentedPill($("#qualitySegment"), animate);
  syncSegmentedPill($("#librarySegment"), animate);
  syncSegmentedPill($("#themeSegment"), animate);
}

function applyTheme(theme = state.theme) {
  state.theme = theme;
  localStorage.setItem("musicdock.theme", theme);

  const shichen = getCurrentShichen();
  const wuxingKey = resolveWuxingKey();
  const wx = WUXING_THEMES[wuxingKey] || WUXING_THEMES.chi;

  // 在「自动深浅 + 亥/子/丑（黑）」夜间自动切入纯黑护眼 OLED
  const sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolvedMode =
    theme === "dark"
      ? "dark"
      : theme === "light"
        ? "light"
        : wuxingKey === "hei" || sysDark
          ? "dark"
          : "light";

  document.documentElement.setAttribute("data-wuxing", wuxingKey);
  document.documentElement.setAttribute("data-resolved-mode", resolvedMode);
  if (resolvedMode === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.setAttribute("data-theme", "light");
  }

  const metaColor = $("#metaThemeColor");
  if (metaColor) {
    metaColor.setAttribute("content", resolvedMode === "dark" ? wx.darkBg : wx.lightBg);
  }

  // 直接通过图标状态表现深浅外观，不弹任何提示框
  const themeBtn = $("#themeQuickBtn");
  if (themeBtn) {
    themeBtn.replaceChildren(icon(resolvedMode === "dark" ? "moon" : "sun"));
    themeBtn.title = theme === "auto" ? "外观：自动" : resolvedMode === "dark" ? "外观：深色" : "外观：浅色";
  }

  const label = state.wuxing === "auto"
    ? `${shichen.name} · ${wx.name}`
    : `${wx.name} · ${wx.element}`;
  if ($("#shichenLabel")) $("#shichenLabel").textContent = label;
  if ($("#sidebarShichen")) $("#sidebarShichen").textContent = `${shichen.name} · ${wx.name}（${wx.element}）`;
  if ($("#settingsWuxingSub")) {
    $("#settingsWuxingSub").textContent =
      state.wuxing === "auto" ? `自动 · 当前${shichen.name}（${wx.name}）` : `已固定 · ${wx.name}（${wx.element}）`;
  }

  $$("#themeSegment .seg-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.theme === theme);
  });
  syncSegmentedPill($("#themeSegment"), true);
}

function setWuxingPreference(key) {
  state.wuxing = key;
  localStorage.setItem("cloudmusic.wuxing", key);
  applyTheme(state.theme);
  pulseIcon($("#shichenPill"), "icon-spin-pop");
}

function openWuxingModal() {
  const shichen = getCurrentShichen();
  const autoChecked = state.wuxing === "auto";
  const activeKey = resolveWuxingKey();

  const autoToggle = el("input", {
    type: "checkbox",
    class: "ios-switch",
    checked: autoChecked,
  });

  const orbButtons = new Map();
  const syncOrbStates = () => {
    const curKey = resolveWuxingKey();
    autoToggle.checked = state.wuxing === "auto";
    for (const [k, btn] of orbButtons.entries()) {
      btn.classList.toggle("is-active", curKey === k);
    }
  };

  autoToggle.addEventListener("change", () => {
    setWuxingPreference(autoToggle.checked ? "auto" : resolveWuxingKey());
    syncOrbStates();
  });

  const grid = el("div", { class: "wuxing-grid" });
  for (const key of ["qing", "chi", "huang", "bai", "hei"]) {
    const wx = WUXING_THEMES[key];
    const isSel = activeKey === key;
    const btn = el(
      "button",
      {
        type: "button",
        class: `wuxing-orb-btn${isSel ? " is-active" : ""}`,
        onClick: () => {
          // 切换五色不弹出任何提示，仅实时切换界面光晕并点亮图标
          setWuxingPreference(key);
          syncOrbStates();
          pulseIcon(btn, "is-added-pop");
        },
      },
      el("span", { class: `wuxing-orb orb-${key}` }),
      el("strong", { text: wx.name }),
      el("span", { text: wx.hours })
    );
    orbButtons.set(key, btn);
    grid.append(btn);
  }

  const body = el(
    "div",
    {},
    el(
      "label",
      { class: "rt-fade-row", style: "margin-bottom:4px" },
      el(
        "span",
        {},
        el("strong", { style: "display:block;font-size:14.5px", text: "随十二时辰自动流转" }),
        el("small", { style: "font-size:12px;color:var(--text-secondary)", text: `当前 ${shichen.name} · ${WUXING_THEMES[shichen.color].name}（${WUXING_THEMES[shichen.color].element}）` })
      ),
      autoToggle
    ),
    grid,
    el("p", {
      style: "margin:4px 0 0;font-size:12px;color:var(--text-secondary);text-align:center",
      text: "《黄帝内经》五色：青（木）· 赤（火）· 黄（土）· 白（金）· 黑（水）",
    })
  );

  openModal(
    "十二时辰 · 五色主题",
    body,
    el("button", { class: "btn-apple-primary", type: "button", text: "完成", onClick: closeModal })
  );
}

function openDonateModal() {
  const body = el(
    "div",
    { class: "donate-card" },
    el("img", { src: "/static/icons/donate-qr.jpg", alt: "微信收款码", class: "donate-qr-img" }),
    el("p", { text: "感谢支持 CloudMusic · 长按或扫码赞赏" })
  );
  openModal(
    "赞赏支持",
    body,
    el("button", { class: "btn-apple-primary", type: "button", text: "关闭", onClick: closeModal })
  );
}

async function init() {
  applyTheme(state.theme);
  setInterval(() => {
    if (state.wuxing === "auto") applyTheme(state.theme);
  }, 60_000);
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (state.theme === "auto") applyTheme("auto");
    });
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (!isStandalone()) {
      $("#pwaBanner").hidden = false;
      const hint = $("#pwaBannerHint");
      if (hint) hint.textContent = "支持一键安装到桌面";
    }
  });

  registerServiceWorker();
  if (!isStandalone()) {
    $("#pwaBanner").hidden = false;
  }

  bindEvents();
  syncPlayModeUI();

  // 初始化菜单滑动高亮底块（并在窗口尺寸变化/旋转时保持贴合）
  requestAnimationFrame(() => syncAllNavPills(false));
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => syncAllNavPills(false)).catch(() => {});
  }
  window.addEventListener("resize", () => syncAllNavPills(false));
  window.addEventListener("orientationchange", () => setTimeout(() => syncAllNavPills(false), 120));

  await ensureAuthenticated();

  await Promise.all([
    loadSources(),
    loadSettings(),
    refreshAllData(),
  ]);

  connectEvents();
  routeFromHash();
  requestAnimationFrame(() => syncAllNavPills(false));

  const initialQuery = new URLSearchParams(location.search).get("q");
  if (initialQuery) {
    switchView("search");
    $("#searchInput").value = initialQuery;
    runSearch(initialQuery);
  }
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

async function refreshAllData() {
  try {
    const [dash, libPayload] = await Promise.all([
      api("/api/dashboard"),
      api("/api/library?limit=500"),
    ]);
    state.user = dash.user || null;
    state.isGuest = dash.is_guest !== undefined ? Boolean(dash.is_guest) : !state.user;
    state.isAdmin = Boolean(dash.is_admin);
    state.library = libPayload.items || [];
    state.libraryUids = new Set([
      ...(dash.library_uids || []),
      ...state.library.map((i) => i.uid).filter(Boolean),
    ]);
    state.libraryStats = dash.stats || libPayload.stats || state.libraryStats;
    state.playlists = dash.playlists || [];
    state.itunesStatus = dash.itunes || state.itunesStatus;
    state.ringtones = dash.ringtones || state.ringtones;
    state.network = dash.network || state.network;
    if (dash.downloads) {
      state.queue = dash.downloads;
      renderQueue();
    }
    renderAccountUI();
    renderHome();
    renderLibrary();
    renderPlaylists();
    renderSidebarPlaylists();
    renderNetworkAndItunesSettings();
    if (state.view === "search" && state.order.length) {
      syncAllDownloadRings();
    }
    if (state.isAdmin) {
      loadAdminUsers();
    }
    if (state.activePlaylistId !== null) {
      await openPlaylistDetail(state.activePlaylistId, false);
    }
  } catch (err) {
    toast("数据加载失败", err.message, "error");
  }
}

/* ---------- 多用户账号、试用无缝升级与主管理员 (ipan) ---------- */

function renderAccountUI() {
  const pill = $("#homeAccountBtn");
  const avatar = $("#homeAccountAvatar");
  const nameEl = $("#homeAccountName");
  const sbLabel = $("#sidebarAccountLabel");
  const setTitle = $("#settingsAccountTitle");
  const setSub = $("#settingsAccountSub");
  const setAct = $("#settingsAccountAction");
  const logoutBtn = $("#settingsLogoutBtn");
  const adminGroup = $("#adminUsersGroup");

  if (state.user) {
    const uname = state.user.username;
    const initial = uname.slice(0, 1).toUpperCase();
    if (pill) pill.classList.add("is-logged-in");
    if (avatar) avatar.textContent = initial;
    if (nameEl) nameEl.textContent = state.isAdmin ? `${uname} · 管` : uname;
    if (sbLabel) sbLabel.textContent = state.isAdmin ? `${uname}（管理员）` : uname;
    if (setTitle) setTitle.textContent = state.isAdmin ? `${uname} · 主管理员` : uname;
    if (setSub) setSub.textContent = "专属独立歌单与曲库已开启 · 更新不丢失";
    if (setAct) {
      setAct.textContent = "已登录";
      setAct.className = "status-tag is-ok";
    }
    if (logoutBtn) logoutBtn.hidden = false;
    if (adminGroup) adminGroup.hidden = !state.isAdmin;
  } else {
    if (pill) pill.classList.remove("is-logged-in");
    if (avatar) avatar.replaceChildren(icon("user"));
    if (nameEl) nameEl.textContent = "登录";
    if (sbLabel) sbLabel.textContent = "登录 / 注册";
    if (setTitle) setTitle.textContent = "访客试用模式";
    if (setSub) setSub.textContent = "无需注册即可完整体验，喜欢后注册可保留全部数据";
    if (setAct) {
      setAct.textContent = "登录 / 注册";
      setAct.className = "status-tag";
    }
    if (logoutBtn) logoutBtn.hidden = true;
    if (adminGroup) adminGroup.hidden = true;
  }
}

function openAuthModal(initialTab = "login") {
  if (state.user) {
    const body = el(
      "div",
      {},
      el(
        "div",
        { class: "auth-hint-card" },
        el("strong", {
          style: "display:block;font-size:15px;margin-bottom:4px",
          text: state.isAdmin ? `${state.user.username}（主管理员）` : state.user.username,
        }),
        el("span", {
          text: `独立曲库 ${state.libraryStats.count || 0} 首 · 歌单 ${state.libraryStats.playlists_count || 0} 个 · 升级更新数据自动保留`,
        })
      ),
      el(
        "div",
        { class: "action-sheet-list" },
        state.isAdmin
          ? actionItem("shield", "管理全部用户", "查看并删除其他注册用户", () => {
              closeModal();
              switchView("settings");
              setTimeout(() => $("#adminUsersGroup")?.scrollIntoView({ behavior: "smooth" }), 80);
            }, "is-accent")
          : null,
        actionItem("user", "切换其他账号", "退出当前账号并登录另一个用户", async () => {
          await logoutAccount(false);
          openAuthModal("login");
        }),
        actionItem("close", "退出登录（回到试用模式）", "退出后你的歌单和歌曲仍安全保存在云端", async () => {
          closeModal();
          await logoutAccount(true);
        }, "is-danger")
      )
    );
    openModal(
      "我的账号",
      body,
      el("button", { class: "btn-apple-primary", type: "button", text: "完成", onClick: closeModal })
    );
    return;
  }

  let mode = initialTab === "register" ? "register" : "login";
  const tabLogin = el("button", { type: "button", class: "auth-tab-btn", text: "登录" });
  const tabReg = el("button", { type: "button", class: "auth-tab-btn", text: "注册新账号" });
  const hintBox = el("div", { class: "auth-hint-card" });
  const userInput = el("input", {
    class: "ios-input",
    type: "text",
    placeholder: "输入用户名（2-32位）",
    autocomplete: "username",
    maxlength: "32",
  });
  const passInput = el("input", {
    class: "ios-input",
    type: "password",
    placeholder: "输入密码（至少4位）",
    autocomplete: "current-password",
    maxlength: "128",
  });
  const errEl = el("p", { style: "margin:4px 0 0;font-size:12.5px;color:var(--danger);font-weight:600", hidden: true });
  const submitBtn = el("button", { class: "btn-apple-primary full-width", type: "submit", text: "登录" });

  const syncMode = () => {
    tabLogin.classList.toggle("is-active", mode === "login");
    tabReg.classList.toggle("is-active", mode === "register");
    errEl.hidden = true;
    if (mode === "register") {
      hintBox.textContent = "注册后拥有专属曲库与歌单，彼此隔离不串数据；试用期间下载的歌曲和新建歌单会自动并入新账号。";
      passInput.autocomplete = "new-password";
      submitBtn.textContent = "注册并同步当前数据";
    } else {
      hintBox.textContent = "登录后自动恢复你的专属歌单与已下载歌曲，每次工作台更新均不受影响。";
      passInput.autocomplete = "current-password";
      submitBtn.textContent = "登录 CloudMusic";
    }
  };

  tabLogin.addEventListener("click", () => { mode = "login"; syncMode(); userInput.focus(); });
  tabReg.addEventListener("click", () => { mode = "register"; syncMode(); userInput.focus(); });
  syncMode();

  const form = el(
    "form",
    {},
    el("div", { class: "auth-tabs" }, tabLogin, tabReg),
    hintBox,
    el("div", { class: "modal-field" }, el("label", { text: "用户名" }), userInput),
    el("div", { class: "modal-field" }, el("label", { text: "密码" }), passInput),
    errEl,
    el("div", { style: "margin-top:14px" }, submitBtn)
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!username || !password) {
      errEl.textContent = "请输入用户名和密码";
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = mode === "register" ? "正在注册…" : "正在登录…";
    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const res = await api(endpoint, {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      state.user = res.user || null;
      state.isGuest = !state.user;
      state.isAdmin = Boolean(state.user?.is_admin);
      state.activePlaylistId = null;
      state.activePlaylistDetail = null;
      resetDashboardAnimation();
      closeModal();
      connectEvents();
      await refreshAllData();
      const mig = res.migrated || {};
      const movedCount = (mig.tracks || 0) + (mig.playlists || 0);
      toast(
        mode === "register" ? `欢迎加入，${state.user.username}` : `欢迎回来，${state.user.username}`,
        movedCount > 0 ? `已自动同步试用期间的 ${mig.tracks || 0} 首歌曲与 ${mig.playlists || 0} 个歌单` : "专属曲库与歌单已就绪",
        "success"
      );
    } catch (err) {
      errEl.textContent = err.message || "操作失败";
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
      syncMode();
    }
  });

  openModal("登录 / 注册", form);
  setTimeout(() => userInput.focus(), 60);
}

async function logoutAccount(showToast = true) {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {
    /* ignore */
  }
  state.user = null;
  state.isGuest = true;
  state.isAdmin = false;
  state.adminUsers = [];
  state.activePlaylistId = null;
  state.activePlaylistDetail = null;
  resetDashboardAnimation();
  $("#playlistDetailView").hidden = true;
  $("#playlistsOverview").hidden = false;
  connectEvents();
  await refreshAllData();
  if (showToast) toast("已退出登录", "当前处于访客试用模式");
}

async function loadAdminUsers() {
  if (!state.isAdmin) return;
  try {
    const res = await api("/api/admin/users");
    state.adminUsers = res.users || [];
    renderAdminUsers();
  } catch {
    /* ignore */
  }
}

function renderAdminUsers() {
  const box = $("#adminUsersList");
  if (!box) return;
  box.replaceChildren();
  if (!state.adminUsers.length) {
    box.append(el("div", { class: "empty-box" }, el("p", { text: "暂无注册用户" })));
    return;
  }
  for (const u of state.adminUsers) {
    const row = el(
      "div",
      { class: "admin-user-row" },
      el(
        "div",
        { class: "admin-user-meta" },
        el("span", { class: "account-avatar", text: (u.username || "?").slice(0, 1).toUpperCase() }),
        el(
          "div",
          { style: "min-width:0" },
          el(
            "strong",
            {},
            el("span", { text: u.username }),
            u.is_admin ? el("span", { class: "admin-badge", text: "主管理员" }) : null
          ),
          el("small", { text: `${u.track_count} 首歌曲 · ${u.playlist_count} 个歌单 · ${fmtBytes(u.storage_size)}` })
        )
      ),
      u.is_admin
        ? el("span", { class: "status-tag is-ok", text: "受保护" })
        : el("button", {
            type: "button",
            class: "btn-danger-sm",
            text: "删除用户",
            onClick: () => confirmDeleteAdminUser(u),
          })
    );
    if (u.is_admin) {
      box.append(row);
    } else {
      box.append(makeSwipeableRow(row, { label: "确认删除", onConfirm: () => deleteAdminUser(u) }));
    }
  }
}

function confirmDeleteAdminUser(u) {
  openModal(
    `删除用户「${u.username}」`,
    el("p", {
      style: "margin:0;font-size:14px;color:var(--text-secondary)",
      text: `确定要永久删除用户「${u.username}」及其 ${u.track_count} 首歌曲与 ${u.playlist_count} 个歌单吗？此操作不可撤销。`,
    }),
    el("button", { class: "btn-apple-secondary", type: "button", text: "取消", onClick: closeModal }),
    el("button", {
      class: "btn-apple-primary",
      type: "button",
      style: "background:var(--danger)",
      text: "确认删除",
      onClick: async () => {
        closeModal();
        await deleteAdminUser(u);
      },
    })
  );
}

async function deleteAdminUser(u) {
  try {
    await api(`/api/admin/users/${u.id}`, { method: "DELETE" });
    toast("已删除用户", u.username, "success");
    await loadAdminUsers();
  } catch (err) {
    toast("删除失败", err.message, "error");
  }
}

/* ---------- iOS 原生左滑确认删除组件 ---------- */

let activeSwipedWrap = null;

function closeActiveSwipe(exceptWrap = null) {
  if (activeSwipedWrap && activeSwipedWrap !== exceptWrap) {
    const content = activeSwipedWrap.querySelector(".swipe-content");
    if (content) content.style.transform = "translate3d(0,0,0)";
    activeSwipedWrap.dataset.open = "0";
    activeSwipedWrap = null;
  }
}

document.addEventListener(
  "pointerdown",
  (e) => {
    if (activeSwipedWrap && !activeSwipedWrap.contains(e.target)) {
      closeActiveSwipe();
    }
  },
  { passive: true }
);

function makeSwipeableRow(contentNode, { label = "确认删除", onConfirm }) {
  const ACTION_W = 92;
  const contentWrap = el("div", { class: "swipe-content" }, contentNode);
  const delBtn = el(
    "button",
    {
      type: "button",
      class: "swipe-delete-btn",
      "aria-label": label,
      onClick: async (e) => {
        e.stopPropagation();
        closeActiveSwipe();
        if (typeof onConfirm === "function") await onConfirm();
      },
    },
    icon("trash"),
    el("span", { text: label })
  );
  const wrap = el(
    "div",
    { class: "swipe-wrap", dataset: { open: "0" } },
    el("div", { class: "swipe-actions" }, delBtn),
    contentWrap
  );

  let startX = 0;
  let startY = 0;
  let baseOffset = 0;
  let currentX = 0;
  let tracking = false;
  let lockedAxis = null; // "x" | "y" | null
  let suppressClick = false;

  const setOffset = (px) => {
    currentX = Math.min(0, Math.max(-ACTION_W - 14, px));
    contentWrap.style.transform = `translate3d(${currentX}px, 0, 0)`;
  };

  const finishGesture = () => {
    if (!tracking) return;
    tracking = false;
    wrap.classList.remove("is-dragging");
    if (lockedAxis === "x") {
      if (currentX < -ACTION_W * 0.42) {
        closeActiveSwipe(wrap);
        currentX = -ACTION_W;
        contentWrap.style.transform = `translate3d(${currentX}px, 0, 0)`;
        wrap.dataset.open = "1";
        activeSwipedWrap = wrap;
      } else {
        currentX = 0;
        contentWrap.style.transform = "translate3d(0, 0, 0)";
        wrap.dataset.open = "0";
        if (activeSwipedWrap === wrap) activeSwipedWrap = null;
      }
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 120);
    }
    lockedAxis = null;
  };

  const onStart = (x, y) => {
    startX = x;
    startY = y;
    baseOffset = wrap.dataset.open === "1" ? -ACTION_W : 0;
    currentX = baseOffset;
    tracking = true;
    lockedAxis = null;
  };

  const onMove = (x, y, preventDefaultFn) => {
    if (!tracking) return;
    const dx = x - startX;
    const dy = y - startY;
    if (!lockedAxis) {
      if (Math.hypot(dx, dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        lockedAxis = "x";
        closeActiveSwipe(wrap);
        wrap.classList.add("is-dragging");
      } else {
        lockedAxis = "y";
        tracking = false;
        return;
      }
    }
    if (lockedAxis === "x") {
      if (preventDefaultFn) preventDefaultFn();
      setOffset(baseOffset + dx);
    }
  };

  // Touch events (iPhone / iPad / Android / 鸿蒙)
  contentWrap.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      onStart(e.touches[0].clientX, e.touches[0].clientY);
    },
    { passive: true }
  );
  contentWrap.addEventListener(
    "touchmove",
    (e) => {
      if (!tracking || e.touches.length !== 1) return;
      onMove(e.touches[0].clientX, e.touches[0].clientY, () => e.preventDefault());
    },
    { passive: false }
  );
  contentWrap.addEventListener("touchend", finishGesture);
  contentWrap.addEventListener("touchcancel", finishGesture);

  // Mouse drag support (Desktop)
  contentWrap.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    onStart(e.clientX, e.clientY);
    const onWinMove = (ev) => onMove(ev.clientX, ev.clientY, null);
    const onWinUp = () => {
      window.removeEventListener("mousemove", onWinMove);
      window.removeEventListener("mouseup", onWinUp);
      finishGesture();
    };
    window.addEventListener("mousemove", onWinMove);
    window.addEventListener("mouseup", onWinUp);
  });

  contentWrap.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (wrap.dataset.open === "1") {
        e.preventDefault();
        e.stopPropagation();
        closeActiveSwipe();
      }
    },
    true
  );

  return wrap;
}

/* ---------- 玻璃光晕圆形下载进度按钮（无弹窗，百分比 → 红色对号） ---------- */

const RING_RADIUS = 17;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function getDownloadRingState(uid) {
  if (!uid) return { phase: "idle", percent: 0 };
  const activeJob = (state.queue.active || []).find((j) => j.track?.uid === uid);
  if (activeJob) {
    const pct = Math.max(0, Math.min(99, Math.round(Number(activeJob.percent) || 0)));
    return { phase: "active", percent: pct, job: activeJob };
  }
  if (state.libraryUids.has(uid)) {
    return { phase: "done", percent: 100 };
  }
  const recentJob = (state.queue.recent || []).find((j) => j.track?.uid === uid);
  if (recentJob?.status === "done") {
    return { phase: "done", percent: 100, job: recentJob };
  }
  if (recentJob?.status === "failed") {
    return { phase: "failed", percent: 0, job: recentJob };
  }
  return { phase: "idle", percent: 0 };
}

function applyDownloadRingDOM(btn, ringState) {
  btn.classList.remove("is-active", "is-done", "is-failed");
  const bar = btn.querySelector(".dl-ring-bar");
  const inner = btn.querySelector(".dl-ring-inner");
  if (!bar || !inner) return;

  if (ringState.phase === "active") {
    btn.classList.add("is-active");
    const visualPct = Math.max(4, ringState.percent);
    const offset = RING_CIRCUMFERENCE * (1 - visualPct / 100);
    bar.setAttribute("stroke-dashoffset", offset.toFixed(2));
    inner.replaceChildren(el("span", { class: "dl-ring-pct", text: `${ringState.percent}%` }));
    btn.title = `下载中 ${ringState.percent}%`;
  } else if (ringState.phase === "done") {
    btn.classList.add("is-done");
    bar.setAttribute("stroke-dashoffset", "0");
    inner.replaceChildren(el("span", { class: "dl-ring-check" }, icon("check")));
    btn.title = "已下载到本地曲库";
  } else if (ringState.phase === "failed") {
    btn.classList.add("is-failed");
    bar.setAttribute("stroke-dashoffset", RING_CIRCUMFERENCE.toFixed(2));
    inner.replaceChildren(icon("download"));
    btn.title = ringState.job?.error ? `重试下载：${ringState.job.error}` : "重试下载";
  } else {
    bar.setAttribute("stroke-dashoffset", RING_CIRCUMFERENCE.toFixed(2));
    inner.replaceChildren(icon("download"));
    btn.title = "下载到本地曲库";
  }
}

function createDownloadRingButton(track, opts = {}) {
  const uid = track.uid;
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "dl-ring-svg");
  svg.setAttribute("viewBox", "0 0 40 40");
  svg.setAttribute("aria-hidden", "true");

  const trackCircle = document.createElementNS(svgNS, "circle");
  trackCircle.setAttribute("class", "dl-ring-track");
  trackCircle.setAttribute("cx", "20");
  trackCircle.setAttribute("cy", "20");
  trackCircle.setAttribute("r", String(RING_RADIUS));

  const barCircle = document.createElementNS(svgNS, "circle");
  barCircle.setAttribute("class", "dl-ring-bar");
  barCircle.setAttribute("cx", "20");
  barCircle.setAttribute("cy", "20");
  barCircle.setAttribute("r", String(RING_RADIUS));
  barCircle.setAttribute("stroke-dasharray", RING_CIRCUMFERENCE.toFixed(2));
  barCircle.setAttribute("stroke-dashoffset", RING_CIRCUMFERENCE.toFixed(2));

  svg.append(trackCircle, barCircle);

  const inner = el("span", { class: "dl-ring-inner" });
  const btn = el(
    "button",
    {
      type: "button",
      class: "dl-ring-btn",
      dataset: { dlUid: uid },
      "aria-label": `下载 ${track.title || "歌曲"}`,
      onClick: (e) => {
        e.stopPropagation();
        const curState = getDownloadRingState(uid);
        if (curState.phase === "done") {
          const localItem = state.library.find((i) => i.uid === uid);
          if (localItem) {
            playLibraryList([localItem], 0, false);
          }
          return;
        }
        if (curState.phase === "active") return;
        if (opts.autoPlayOnDone) {
          state.autoPlayUidOnDownload = uid;
        }
        // 立即切换为玻璃光晕 0% 进度环，无任何提示框打扰
        applyDownloadRingDOM(btn, { phase: "active", percent: 0 });
        enqueueTracks([track]);
      },
    },
    svg,
    inner
  );

  applyDownloadRingDOM(btn, getDownloadRingState(uid));
  return btn;
}

function updateDownloadRingsForUid(uid) {
  if (!uid) return;
  const ringState = getDownloadRingState(uid);
  $$(".dl-ring-btn").forEach((btn) => {
    if (btn.dataset.dlUid === uid) {
      applyDownloadRingDOM(btn, ringState);
    }
  });
}

function syncAllDownloadRings() {
  $$(".dl-ring-btn").forEach((btn) => {
    if (btn.dataset.dlUid) {
      applyDownloadRingDOM(btn, getDownloadRingState(btn.dataset.dlUid));
    }
  });
}

/* ---------- 优雅的「下载到本地试听」液态玻璃光晕提示卡 ---------- */

function showPreviewFallbackBanner(entry) {
  const banner = $("#previewFallbackBanner");
  if (!banner || !entry) return;
  const trackObj = entry.raw || entry;
  const dlRing = createDownloadRingButton(trackObj, { autoPlayOnDone: true });
  const closeBtn = el(
    "button",
    {
      type: "button",
      class: "icon-circle-sm",
      "aria-label": "关闭提示",
      onClick: hidePreviewFallbackBanner,
    },
    icon("close")
  );
  banner.replaceChildren(
    el("span", { class: "pfb-orb" }, icon("download")),
    el(
      "div",
      { class: "pfb-copy" },
      el("span", { class: "pfb-title", text: "下载到本地试听" }),
      el("span", { class: "pfb-sub", text: `《${entry.title}》点右侧一键无损缓存并播放` })
    ),
    el("div", { class: "pfb-actions" }, dlRing, closeBtn)
  );
  banner.hidden = false;
}

function hidePreviewFallbackBanner() {
  const banner = $("#previewFallbackBanner");
  if (banner) {
    banner.hidden = true;
    banner.replaceChildren();
  }
}

/* ---------- 视图导航 ---------- */

function switchView(view) {
  const allowed = new Set(["home", "search", "library", "playlists", "settings"]);
  if (!allowed.has(view)) view = "home";
  state.view = view;
  for (const name of allowed) {
    const section = $(`#view-${name}`);
    if (section) section.hidden = name !== view;
  }
  $$("[data-view]").forEach((node) => {
    if (node.classList.contains("tab-item") || node.classList.contains("nav-item")) {
      node.classList.toggle("is-active", node.dataset.view === view);
    }
  });
  if (view === "playlists" && state.activePlaylistId === null) {
    $("#playlistsOverview").hidden = false;
    $("#playlistDetailView").hidden = true;
  }
  if (location.hash !== `#${view}`) {
    history.replaceState(null, "", `#${view}`);
  }
  updateSelectionBar();
  syncSlidingPill($("#mainTabbar"), ".tab-item", $("#tabbarSlidingPill"), true);
  syncSlidingPill($("#sidebarNav"), ".nav-item", $("#sidebarSlidingPill"), true);
  requestAnimationFrame(() => {
    if (view === "search") syncSegmentedPill($("#qualitySegment"), false);
    if (view === "library") syncSegmentedPill($("#librarySegment"), false);
    if (view === "settings") syncSegmentedPill($("#themeSegment"), false);
  });
  window.scrollTo({ top: 0, behavior: "instant" });
}

function routeFromHash() {
  const raw = location.hash.replace(/^#/, "");
  if (raw.startsWith("playlist/")) {
    const id = raw.slice("playlist/".length);
    switchView("playlists");
    openPlaylistDetail(id === "favorites" ? "favorites" : Number(id));
    return;
  }
  switchView(raw || "home");
}

/* ---------- 全局事件绑定 ---------- */

function bindEvents() {
  $$("[data-view]").forEach((node) => {
    node.addEventListener("click", (e) => {
      e.preventDefault();
      if (node.dataset.view === "playlists") {
        state.activePlaylistId = null;
      }
      switchView(node.dataset.view);
    });
  });

  // 主题快捷切换（零弹窗，仅图标旋转切换表现）
  $("#themeQuickBtn").addEventListener("click", () => {
    const order = ["auto", "dark", "light"];
    const next = order[(order.indexOf(state.theme) + 1) % order.length];
    applyTheme(next);
    pulseIcon($("#themeQuickBtn"), "icon-spin-pop");
  });
  $("#themeSegment").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme]");
    if (!btn) return;
    applyTheme(btn.dataset.theme);
  });

  // 主页操作
  $("#homeSearchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#homeSearchInput").value.trim();
    switchView("search");
    if (q) {
      $("#searchInput").value = q;
      runSearch(q);
    } else {
      $("#searchInput").focus();
    }
  });
  $("#homeSuggestions").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-q]");
    if (!btn) return;
    switchView("search");
    $("#searchInput").value = btn.dataset.q;
    runSearch(btn.dataset.q);
  });
  $("#homePlayAllBtn").addEventListener("click", () => playLibraryList(state.library, 0, false));
  $("#homeShuffleBtn").addEventListener("click", () => playLibraryList(state.library, 0, true));
  $("#homeRingtoneBtn").addEventListener("click", openRingtoneStudioModal);
  $("#homeManageRingtonesBtn").addEventListener("click", openRingtoneStudioModal);
  $("#sidebarRingtoneBtn").addEventListener("click", openRingtoneStudioModal);
  $("#statRingtonesCard").addEventListener("click", openRingtoneStudioModal);
  $("#homeNewPlaylistBtn").addEventListener("click", () => openCreatePlaylistModal());
  $("#sidebarNewPlaylist").addEventListener("click", () => openCreatePlaylistModal());
  $("#createPlaylistBtn").addEventListener("click", () => openCreatePlaylistModal());
  $("#playlistImportBtn").addEventListener("click", openExternalPlaylistModal);
  $("#playlistsImportExtBtn").addEventListener("click", openExternalPlaylistModal);
  $("#homeExportFilesBtn").addEventListener("click", openBatchExportDialog);
  $("#homeImportItunesBtn").addEventListener("click", () => importTracksToItunes(state.library.map((i) => i.id)));
  $("#statLosslessCard").addEventListener("click", () => {
    state.libraryTab = "lossless";
    syncLibrarySegment();
    renderLibrary();
    switchView("library");
  });

  // 十二时辰五色主题 & 赞赏码 & 跨平台安装
  $("#shichenPill").addEventListener("click", openWuxingModal);
  $("#settingsWuxingBtn").addEventListener("click", openWuxingModal);
  $("#homeDonateBtn").addEventListener("click", openDonateModal);
  $("#sidebarDonateBtn").addEventListener("click", openDonateModal);
  $("#settingsDonateBtn").addEventListener("click", openDonateModal);
  $("#openPwaGuideBtn").addEventListener("click", openIphoneGuideModal);
  $("#settingsPwaBtn").addEventListener("click", openIphoneGuideModal);

  // 账号注册登录 & 管理员用户刷新
  $("#homeAccountBtn")?.addEventListener("click", () => openAuthModal("login"));
  $("#sidebarAccountBtn")?.addEventListener("click", () => openAuthModal("login"));
  $("#settingsAccountBtn")?.addEventListener("click", () => openAuthModal("login"));
  $("#settingsLogoutBtn")?.addEventListener("click", () => logoutAccount(true));
  $("#adminRefreshUsersBtn")?.addEventListener("click", loadAdminUsers);

  // 下载队列抽屉与记录清空
  $("#homeQueueBtn").addEventListener("click", openQueueSheet);
  $("#searchQueueBtn").addEventListener("click", openQueueSheet);
  $("#sidebarQueueBtn").addEventListener("click", openQueueSheet);
  $("#closeQueue").addEventListener("click", closeQueueSheet);
  $("#scrim").addEventListener("click", closeQueueSheet);
  $("#clearQueueHistoryBtn")?.addEventListener("click", clearDownloadHistory);

  // 搜索交互
  $("#searchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#searchInput").value.trim();
    if (!q) {
      $("#searchInput").focus();
      return;
    }
    runSearch(q);
  });
  $("#searchInput").addEventListener("input", () => {
    $("#clearSearchInput").hidden = !$("#searchInput").value;
  });
  $("#clearSearchInput").addEventListener("click", () => {
    $("#searchInput").value = "";
    $("#clearSearchInput").hidden = true;
    $("#searchInput").focus();
  });
  $("#qualitySegment").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-quality]");
    if (!btn) return;
    state.quality = btn.dataset.quality;
    localStorage.setItem("musicdock.quality", state.quality);
    syncQualitySegment();
  });
  $("#sourceFilter").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-source]");
    if (!chip) return;
    toggleSource(chip.dataset.source);
  });

  // 资料库交互
  $("#libraryFilter").addEventListener("input", (e) => {
    state.libraryFilter = e.target.value.trim();
    renderLibrary();
  });
  $("#librarySegment").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lib-tab]");
    if (!btn) return;
    state.libraryTab = btn.dataset.libTab;
    syncLibrarySegment();
    renderLibrary();
  });
  $("#libraryPlayAllBtn").addEventListener("click", () => playLibraryList(filteredLibrary(), 0, false));
  $("#libraryShuffleBtn").addEventListener("click", () => playLibraryList(filteredLibrary(), 0, true));
  $("#libraryItunesAllBtn").addEventListener("click", () => {
    const ids = filteredLibrary().map((i) => i.id);
    if (!ids.length) {
      toast("曲库为空", "先去搜索并下载几首歌吧。");
      return;
    }
    importTracksToItunes(ids);
  });
  $("#librarySelectToggle").addEventListener("click", () => {
    state.librarySelectMode = !state.librarySelectMode;
    if (!state.librarySelectMode) state.selectedLibrary.clear();
    $("#librarySelectToggle").textContent = state.librarySelectMode ? "完成" : "选择";
    renderLibrary();
    updateSelectionBar();
  });

  // 歌单详情交互
  $("#playlistBackBtn").addEventListener("click", () => {
    state.activePlaylistId = null;
    state.activePlaylistDetail = null;
    $("#playlistDetailView").hidden = true;
    $("#playlistsOverview").hidden = false;
    history.replaceState(null, "", "#playlists");
  });
  $("#playlistMoreBtn").addEventListener("click", openPlaylistMenuModal);
  $("#playlistPlayAllBtn").addEventListener("click", () => {
    const items = state.activePlaylistDetail?.items || [];
    playLibraryList(items, 0, false);
  });
  $("#playlistShuffleBtn").addEventListener("click", () => {
    const items = state.activePlaylistDetail?.items || [];
    playLibraryList(items, 0, true);
  });
  $("#playlistAddTracksBtn").addEventListener("click", openAddTracksToActivePlaylistModal);
  $("#playlistExportZipBtn").addEventListener("click", exportActivePlaylistZip);
  $("#playlistImportItunesBtn").addEventListener("click", importActivePlaylistToItunes);

  // 设置保存
  $("#settingsForm").addEventListener("submit", saveSettings);
  $("#openFolderBtn").addEventListener("click", openMusicFolder);

  // Modal
  $("#modalClose").addEventListener("click", closeModal);
  $("#modalLayer").addEventListener("click", (e) => {
    if (e.target.id === "modalLayer") closeModal();
  });

  // 播放器控制
  $("#miniOpenFull").addEventListener("click", openNowPlaying);
  $("#npCloseBtn").addEventListener("click", closeNowPlaying);
  $("#npBackHomeBtn")?.addEventListener("click", () => {
    closeNowPlaying();
    hidePreviewFallbackBanner();
    switchView("home");
  });
  $("#miniPlayBtn").addEventListener("click", togglePlayback);
  $("#npPlayBtn").addEventListener("click", togglePlayback);
  $("#miniNextBtn").addEventListener("click", () => playNext(true));
  $("#npNextBtn").addEventListener("click", () => playNext(true));
  $("#npPrevBtn").addEventListener("click", playPrev);
  $("#miniModeBtn").addEventListener("click", cyclePlayMode);
  $("#npModeBtn").addEventListener("click", cyclePlayMode);
  $("#npQueueModeBtn").addEventListener("click", cyclePlayMode);
  $("#npQueueClearBtn").addEventListener("click", clearPlayQueue);
  $("#npFavoriteBtn").addEventListener("click", toggleCurrentFavorite);
  $("#npAddToPlaylistBtn").addEventListener("click", () => {
    const cur = state.player.current;
    if (cur?.kind === "library") openAddToPlaylistModal([cur.id]);
    else pulseIcon($("#npDownloadSlot .dl-ring-btn"), "is-added-pop");
  });
  $("#npExportBtn").addEventListener("click", () => {
    const cur = state.player.current;
    if (cur?.kind === "library") exportTrackToIphoneFiles(cur);
    else pulseIcon($("#npDownloadSlot .dl-ring-btn"), "is-added-pop");
  });
  $("#npMoreBtn").addEventListener("click", () => {
    const cur = state.player.current;
    if (!cur) return;
    if (cur.kind === "library") openTrackActionSheet(cur);
    else {
      openModal(cur.title, el("div", { class: "action-sheet-list" },
        actionItem("download", "下载到本地曲库", "无损优先，自动写入封面与歌词", () => {
          closeModal();
          enqueueTracks([cur.raw || cur]);
        })
      ));
    }
  });

  $$(".np-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchNpTab(btn.dataset.npTab));
  });

  const npSeek = $("#npSeek");
  npSeek.addEventListener("pointerdown", () => { state.player.isSeeking = true; });
  npSeek.addEventListener("pointerup", () => { state.player.isSeeking = false; });
  npSeek.addEventListener("input", () => {
    const audio = $("#audio");
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = (Number(npSeek.value) / 1000) * audio.duration;
      updatePlayerTimeUI();
      updateMediaSessionPosition(true);
    }
  });

  // Audio 元素事件（锁屏 / 熄屏后台持续播放守护：除非用户主动暂停）
  const audio = $("#audio");
  audio.addEventListener("timeupdate", () => {
    updatePlayerTimeUI();
    updateMediaSessionPosition(false);
  });
  audio.addEventListener("loadedmetadata", () => {
    updatePlayerTimeUI();
    updateMediaSessionPosition(true);
  });
  audio.addEventListener("seeked", () => updateMediaSessionPosition(true));
  audio.addEventListener("playing", () => {
    state.player.autoResumeAttempts = 0;
    clearTimeout(state.player.resumeTimer);
    hidePreviewFallbackBanner();
    document.body.classList.add("is-playing");
    syncPlayPauseIcons(true);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    updateMediaSessionPosition(true);
  });
  audio.addEventListener("play", () => {
    hidePreviewFallbackBanner();
    document.body.classList.add("is-playing");
    syncPlayPauseIcons(true);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
  });
  audio.addEventListener("pause", () => {
    document.body.classList.remove("is-playing");
    syncPlayPauseIcons(false);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    // 若非用户主动暂停且曲目未结束，锁屏/切后台/网络缓冲导致的意外暂停将自动续播
    if (!state.player.userPaused && state.player.current && !audio.ended && !audio.error) {
      scheduleBackgroundResume();
    }
  });
  audio.addEventListener("stalled", () => {
    if (!state.player.userPaused && state.player.current && audio.paused && !audio.ended) {
      scheduleBackgroundResume();
    }
  });
  audio.addEventListener("canplay", () => {
    if (!state.player.userPaused && state.player.current && audio.paused && !audio.ended) {
      audio.play().catch(() => {});
    }
  });
  audio.addEventListener("ended", () => {
    handleTrackEnded();
  });
  audio.addEventListener("error", () => {
    const cur = state.player.current;
    if (!cur) return;
    if (cur.kind === "preview") {
      showPreviewFallbackBanner(cur);
    } else {
      toast("音频暂不可播放", "请检查本地文件是否存在");
    }
  });

  // 锁屏 / 熄屏 / 切回前台时的后台播放守护与低功耗画布调度
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      // 熄屏后立即停止 Canvas 渲染节省电量，同时保持原生音频持续播放
      stopVisualizer();
      if (!state.player.userPaused && state.player.current && audio.paused && !audio.ended && !audio.error) {
        audio.play().catch(() => {});
      }
    } else {
      if (state.player.npOpen) startVisualizer();
      updateMediaSessionPosition(true);
      if (!state.player.userPaused && state.player.current && audio.paused && !audio.ended && !audio.error) {
        audio.play().catch(() => {});
      }
    }
  });

  // 键盘快捷键
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.code === "Space" && state.player.current) {
      e.preventDefault();
      togglePlayback();
    } else if (e.key === "Escape") {
      if (!$("#modalLayer").hidden) closeModal();
      else if (state.player.npOpen) closeNowPlaying();
      else if ($("#queueSheet").classList.contains("is-open")) closeQueueSheet();
    }
  });

  window.addEventListener("hashchange", routeFromHash);
}

/* ---------- 音源与设置 ---------- */

async function loadSources() {
  try {
    const payload = await api("/api/sources");
    state.sources = payload.sources || [];
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("musicdock.sources") || "null"); } catch { saved = null; }
    const valid = new Set(state.sources.map((s) => s.key));
    const cleaned = Array.isArray(saved) ? saved.filter((k) => valid.has(k)) : null;
    state.enabled = new Set(
      cleaned && cleaned.length
        ? cleaned
        : state.sources.filter((s) => s.default_enabled).map((s) => s.key)
    );
    if (!state.enabled.size && state.sources.length) state.enabled.add(state.sources[0].key);
    renderSourceFilter();
    renderSourceNotes();
  } catch (err) {
    toast("音源加载失败", err.message, "error");
  }
}

function renderSourceFilter() {
  const box = $("#sourceFilter");
  box.replaceChildren();
  for (const s of state.sources) {
    const on = state.enabled.has(s.key);
    box.append(
      el(
        "button",
        {
          type: "button",
          class: `source-chip ${on ? "is-on" : "is-off"}`,
          dataset: { source: s.key },
          title: s.note || s.name,
        },
        el("span", { class: "dot", style: `--c:${safeColor(s.accent)}` }),
        s.short || s.name
      )
    );
  }
}

function renderSourceNotes() {
  const list = $("#sourceNotes");
  list.replaceChildren();
  for (const s of state.sources) {
    list.append(
      el(
        "li",
        {},
        el("span", { class: "dot", style: `--c:${safeColor(s.accent)}` }),
        el("span", { class: "name", text: s.name }),
        el("span", { class: "note", text: s.supports_lossless ? "支持无损" : "标准音质" })
      )
    );
  }
}

function toggleSource(key) {
  if (state.enabled.has(key)) {
    if (state.enabled.size === 1) {
      toast("至少保留一个音源");
      return;
    }
    state.enabled.delete(key);
  } else {
    state.enabled.add(key);
  }
  localStorage.setItem("musicdock.sources", JSON.stringify([...state.enabled]));
  renderSourceFilter();
}

async function loadSettings() {
  try {
    const s = await api("/api/settings");
    state.settings = s;
    state.itunesStatus = s.itunes_status || state.itunesStatus;
    $("#saveDir").value = s.save_dir || "";
    $("#concurrency").value = String(s.concurrency || 2);
    $("#defaultQuality").value = s.quality_pref || "lossless";
    $("#mirrorToggle").checked = Boolean(s.mirror_enabled);
    $("#itunesAutoToggle").checked = Boolean(s.itunes_auto_import);
    $("#itunesDir").value = s.itunes_dir || "";
    $("#appleExportCompat").value = s.apple_export_compat || "apple";
    $("#versionText").textContent = `CloudMusic v${s.version}`;
    if (!localStorage.getItem("musicdock.quality")) {
      state.quality = s.quality_pref || "lossless";
    }
    syncQualitySegment();
    renderNetworkAndItunesSettings();
  } catch (err) {
    toast("设置加载失败", err.message, "error");
  }
}

function renderNetworkAndItunesSettings() {
  const st = state.itunesStatus;
  if (st) {
    const badge = $("#itunesEnvBadge");
    const sum = $("#itunesEnvSummary");
    if (st.auto_add_dir) {
      badge.textContent = st.supports_alac ? "直连 · ALAC" : "直连";
      badge.className = "status-tag is-ok";
      sum.textContent = st.auto_add_dir;
    } else {
      badge.textContent = st.supports_alac ? "ALAC 就绪" : "导出包";
      badge.className = "status-tag";
      sum.textContent = st.supports_alac ? "支持 FLAC 无损转 ALAC" : "支持导出兼容包";
    }
  }
  const lan = state.network?.lan?.[0]?.url;
  if (lan && $("#settingsLanUrl")) {
    $("#settingsLanUrl").textContent = "iPhone / iPad / 安卓 / 鸿蒙";
  }
}

async function saveSettings(e) {
  e.preventDefault();
  try {
    const payload = {
      save_dir: $("#saveDir").value.trim(),
      concurrency: Number($("#concurrency").value),
      quality_pref: $("#defaultQuality").value,
      mirror_enabled: $("#mirrorToggle").checked,
      itunes_auto_import: $("#itunesAutoToggle").checked,
      itunes_dir: $("#itunesDir").value.trim(),
      apple_export_compat: $("#appleExportCompat").value,
    };
    const updated = await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    state.settings = { ...(state.settings || {}), ...updated };
    state.itunesStatus = updated.itunes_status || state.itunesStatus;
    renderNetworkAndItunesSettings();
    toast("已保存", "", "success");
  } catch (err) {
    toast("保存失败", err.message, "error");
  }
}

async function openMusicFolder() {
  try {
    await api("/api/open-folder", { method: "POST" });
    toast("已打开目录");
  } catch (err) {
    toast("无法打开目录", err.message, "error");
  }
}

function syncQualitySegment() {
  $$("#qualitySegment .seg-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.quality === state.quality);
  });
  syncSegmentedPill($("#qualitySegment"), true);
}

function syncLibrarySegment() {
  $$("#librarySegment .seg-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.libTab === state.libraryTab);
  });
  syncSegmentedPill($("#librarySegment"), true);
}

/* ---------- Dashboard 数据加载动效（依次出现 + Ease Out 递增 + 左向右绘制趋势线） ---------- */

function resetDashboardAnimation() {
  for (const tid of state.dashboardAnim.timers) clearTimeout(tid);
  state.dashboardAnim.timers = [];
  state.dashboardAnim.played = false;
  state.dashboardAnim.lastTrendKey = "";
  $$("[data-dash-reveal]").forEach((node) => {
    node.classList.remove("is-revealed", "is-settled");
  });
  const lineEl = $("#homeTrendLine");
  const areaEl = $("#homeTrendArea");
  const dotEl = $("#homeTrendDot");
  const glowEl = $("#homeTrendDotGlow");
  lineEl?.classList.remove("is-drawing");
  areaEl?.classList.remove("is-drawn");
  dotEl?.classList.remove("is-shown");
  glowEl?.classList.remove("is-shown");
}

function animateMetricCountUp(elNode, targetValue, duration = 900, delay = 0) {
  if (!elNode) return;
  const target = Math.max(0, Math.round(Number(targetValue) || 0));
  if (elNode._countRaf) {
    cancelAnimationFrame(elNode._countRaf);
    elNode._countRaf = 0;
  }
  elNode.textContent = "0";
  if (target === 0) return;

  const startTimer = setTimeout(() => {
    const startTs = performance.now();
    const tick = (now) => {
      const elapsed = now - startTs;
      const t = Math.min(1, elapsed / duration);
      // Cubic Ease-Out: 1 - (1 - t)^3
      const eased = 1 - Math.pow(1 - t, 3);
      const current = Math.round(target * eased);
      elNode.textContent = String(current);
      if (t < 1) {
        elNode._countRaf = requestAnimationFrame(tick);
      } else {
        elNode.textContent = String(target);
        elNode._countRaf = 0;
      }
    };
    elNode._countRaf = requestAnimationFrame(tick);
  }, delay);
  state.dashboardAnim.timers.push(startTimer);
}

function buildSmoothCurvePath(points) {
  if (!points.length) return { line: "", area: "" };
  if (points.length === 1) {
    const p = points[0];
    return {
      line: `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`,
      area: `M ${p.x.toFixed(1)} 72 L ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${p.x.toFixed(1)} 72 Z`,
    };
  }
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.max(8, Math.min(64, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.max(8, Math.min(64, p2.y - (p3.y - p1.y) / 6));
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  const first = points[0];
  const last = points[points.length - 1];
  const area = `${d} L ${last.x.toFixed(1)} 72 L ${first.x.toFixed(1)} 72 Z`;
  return { line: d, area };
}

function buildDashboardTrendSeries() {
  const days = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dt = new Date(today.getTime() - offset * 86400_000);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    const label = offset === 0 ? "今日" : `${dt.getMonth() + 1}/${dt.getDate()}`;
    days.push({ key, label, added: 0, cumulative: 0 });
  }
  const firstDayKey = days[0].key;
  let baseline = 0;

  const allDated = [
    ...(state.library || []),
    ...(state.playlists || []),
    ...(state.ringtones?.items || []),
  ];
  for (const item of allDated) {
    const raw = String(item.created_at || "").slice(0, 10);
    if (!raw) continue;
    if (raw < firstDayKey) {
      baseline += 1;
    } else {
      const bucket = days.find((d) => d.key === raw);
      if (bucket) bucket.added += 1;
    }
  }

  let running = baseline;
  let hasRealData = baseline > 0;
  for (const d of days) {
    running += d.added;
    d.cumulative = running;
    if (d.added > 0) hasRealData = true;
  }

  const values = hasRealData
    ? days.map((d) => d.cumulative)
    : [1.0, 1.35, 1.25, 1.8, 2.15, 2.55, 3.0];

  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const span = Math.max(1, maxV - minV);
  const padX = 6;
  const usableW = 320 - padX * 2;
  const topY = 12;
  const bottomY = 58;

  const points = values.map((v, idx) => {
    const x = padX + (idx / (values.length - 1)) * usableW;
    const norm = maxV === minV ? 0.55 : (v - minV) / span;
    const y = bottomY - norm * (bottomY - topY);
    return { x, y };
  });

  const totalTracks = state.libraryStats?.count || 0;
  const losslessCount = state.libraryStats?.lossless_count || 0;
  const summary = totalTracks > 0
    ? `共 ${totalTracks} 首 · 无损 ${Math.round((losslessCount / Math.max(1, totalTracks)) * 100)}%`
    : "近 7 日 · 待入库";

  return { days, points, summary, sig: `${values.join(",")}|${summary}` };
}

function renderHomeTrendChart(animateDraw = false) {
  const lineEl = $("#homeTrendLine");
  const areaEl = $("#homeTrendArea");
  const dotEl = $("#homeTrendDot");
  const glowEl = $("#homeTrendDotGlow");
  const axisEl = $("#homeTrendAxis");
  const sumEl = $("#homeTrendSummary");
  if (!lineEl || !areaEl) return;

  const series = buildDashboardTrendSeries();
  if (sumEl) sumEl.textContent = series.summary;
  if (axisEl) {
    axisEl.replaceChildren(...series.days.map((d) => el("span", { text: d.label })));
  }

  const { line, area } = buildSmoothCurvePath(series.points);
  const lastPt = series.points[series.points.length - 1] || { x: 314, y: 36 };
  lineEl.setAttribute("d", line);
  areaEl.setAttribute("d", area);
  if (dotEl) {
    dotEl.setAttribute("cx", lastPt.x.toFixed(1));
    dotEl.setAttribute("cy", lastPt.y.toFixed(1));
  }
  if (glowEl) {
    glowEl.setAttribute("cx", lastPt.x.toFixed(1));
    glowEl.setAttribute("cy", lastPt.y.toFixed(1));
  }

  if (animateDraw) {
    let totalLen = 360;
    try {
      totalLen = Math.max(1, Math.ceil(lineEl.getTotalLength()));
    } catch {
      totalLen = 360;
    }
    lineEl.classList.remove("is-drawing");
    lineEl.style.strokeDasharray = `${totalLen}`;
    lineEl.style.strokeDashoffset = `${totalLen}`;
    areaEl.classList.remove("is-drawn");
    dotEl?.classList.remove("is-shown");
    glowEl?.classList.remove("is-shown");
    void lineEl.getBoundingClientRect();

    const drawTimer = setTimeout(() => {
      lineEl.classList.add("is-drawing");
      lineEl.style.strokeDashoffset = "0";
    }, 300);
    const areaTimer = setTimeout(() => {
      areaEl.classList.add("is-drawn");
    }, 520);
    const dotTimer = setTimeout(() => {
      dotEl?.classList.add("is-shown");
      glowEl?.classList.add("is-shown");
    }, 1220);
    const settleTimer = setTimeout(() => {
      lineEl.classList.remove("is-drawing");
      lineEl.style.strokeDasharray = "none";
      lineEl.style.strokeDashoffset = "0";
    }, 1580);
    state.dashboardAnim.timers.push(drawTimer, areaTimer, dotTimer, settleTimer);
  } else {
    lineEl.classList.remove("is-drawing");
    lineEl.style.strokeDasharray = "none";
    lineEl.style.strokeDashoffset = "0";
    areaEl.classList.add("is-drawn");
    dotEl?.classList.add("is-shown");
    glowEl?.classList.add("is-shown");
  }
  state.dashboardAnim.lastTrendKey = series.sig;
}

function runDashboardMetricsAndReveal(targets) {
  const revealNodes = $$("[data-dash-reveal]");
  const countNodeMap = [
    { el: $("#statCount"), val: targets.count },
    { el: $("#statLossless"), val: targets.lossless },
    { el: $("#statPlaylists"), val: targets.playlists },
    { el: $("#statRingtones"), val: targets.ringtones },
  ];

  if (!state.dashboardAnim.played) {
    state.dashboardAnim.played = true;
    revealNodes.forEach((node) => {
      const idx = Number(node.dataset.dashReveal || 0);
      const t = setTimeout(() => {
        node.classList.add("is-revealed");
      }, idx * 70);
      state.dashboardAnim.timers.push(t);
    });

    countNodeMap.forEach((item, idx) => {
      animateMetricCountUp(item.el, item.val, 920, idx * 70);
    });
    renderHomeTrendChart(true);

    // 动画结束后固化状态，后续保持绝对稳定不再闪烁或重播
    const settleAll = setTimeout(() => {
      revealNodes.forEach((node) => node.classList.add("is-settled"));
    }, 1580);
    state.dashboardAnim.timers.push(settleAll);
  } else {
    revealNodes.forEach((node) => {
      node.classList.add("is-revealed", "is-settled");
    });
    countNodeMap.forEach((item) => {
      if (item.el) item.el.textContent = String(item.val);
    });
    renderHomeTrendChart(false);
  }
}

/* ---------- 主页 Dashboard 渲染 ---------- */

function renderHome() {
  const st = state.libraryStats;
  const rtCount = (state.ringtones?.items || []).length;
  runDashboardMetricsAndReveal({
    count: st.count || 0,
    lossless: st.lossless_count || 0,
    playlists: st.playlists_count || 0,
    ringtones: rtCount,
  });

  const recentRail = $("#homeRecentRail");
  recentRail.replaceChildren();
  const recent = state.library.slice(0, 12);
  if (!recent.length) {
    recentRail.append(
      el(
        "div",
        { class: "empty-box", style: "width:100%" },
        icon("library"),
        el("strong", { text: "暂无曲目" }),
        el("button", { class: "btn-apple-sm", type: "button", text: "去搜歌", onClick: () => switchView("search") })
      )
    );
  } else {
    recent.forEach((item, idx) => {
      const card = el(
        "button",
        {
          type: "button",
          class: "album-card",
          onClick: () => playLibraryList(recent, idx, false),
        },
        el(
          "div",
          { class: "album-card-art" },
          buildArtNode(trackCoverUrl(item), "library", "style-rose"),
          el("span", { class: "album-card-play" }, icon("play"))
        ),
        el("span", { class: "album-card-title", text: item.title }),
        el("span", { class: "album-card-sub", text: item.artist_text })
      );
      recentRail.append(card);
    });
  }

  // 我的歌单横向滚动
  const plRail = $("#homePlaylistRail");
  plRail.replaceChildren();
  const favCard = makePlaylistCard(
    {
      id: "favorites",
      name: "我喜欢的音乐",
      track_count: st.favorites_count || 0,
      cover_style: "rose",
    },
    true
  );
  plRail.append(favCard);
  for (const pl of state.playlists.slice(0, 10)) {
    plRail.append(makePlaylistCard(pl, true));
  }
  const addCard = el(
    "button",
    {
      type: "button",
      class: "album-card",
      onClick: () => openCreatePlaylistModal(),
    },
    el(
      "div",
      { class: "album-card-art" },
      el("div", { class: "art-fallback style-graphite" }, icon("plus"))
    ),
    el("span", { class: "album-card-title", text: "新建歌单" }),
    el("span", { class: "album-card-sub", text: "创建个人精选" })
  );
  plRail.append(addCard);
  renderHomeRingtones();
}

/* ---------- 多音源流式搜索 ---------- */

function normalizeMatch(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？()（）\[\]【】'"]+/g, "");
}

function sortSearchResults() {
  const target = normalizeMatch(state.search.keyword);
  const tokens = state.search.keyword.split(/\s+/).map(normalizeMatch).filter(Boolean);
  const score = (t) => {
    const title = normalizeMatch(t.title);
    const hay = title + normalizeMatch(t.artist_text);
    const matched = tokens.filter((tk) => hay.includes(tk)).length;
    const titleHits = tokens.filter((tk) => title.includes(tk)).length;
    const exact = title === target ? 1 : 0;
    const penalty = LOW_PRIORITY_WORDS.some((w) => title.includes(w)) ? 1 : 0;
    return (
      (SOURCE_WEIGHT[t.source] || 3) * 100 +
      exact * 25 -
      penalty * 18 +
      (tokens.length && matched === tokens.length ? 10 : 0) +
      titleHits * 4 +
      matched * 2 +
      (t.lossless ? 3 : 0)
    );
  };
  state.order.sort((a, b) => {
    const left = state.results.get(a);
    const right = state.results.get(b);
    return left && right ? score(right) - score(left) : 0;
  });
}

function runSearch(keyword) {
  state.searchSource?.close();
  state.search = { active: true, done: false, keyword, total: 0, status: {} };
  state.results.clear();
  state.order = [];
  state.selectedSearch.clear();
  $("#clearSearchInput").hidden = !keyword;
  $("#searchBtn").disabled = true;
  $("#searchBtn").textContent = "搜索中";
  renderSearchMeta();
  renderSearchResults();
  updateSelectionBar();

  const keys = [...state.enabled].join(",");
  const es = new EventSource(
    `/api/search/stream?q=${encodeURIComponent(keyword)}&sources=${encodeURIComponent(keys)}&limit=12`
  );
  state.searchSource = es;
  let received = false;

  es.onmessage = (e) => {
    let payload;
    try { payload = JSON.parse(e.data); } catch { return; }
    if (payload.type === "start") {
      for (const item of payload.sources) {
        state.search.status[item.key] = { done: false, count: 0, error: null };
      }
      renderSearchMeta();
    } else if (payload.type === "result") {
      received = true;
      state.search.status[payload.source] = {
        done: true,
        count: payload.count,
        error: payload.error,
      };
      for (const track of payload.tracks || []) {
        if (!state.results.has(track.uid)) {
          state.results.set(track.uid, track);
          state.order.push(track.uid);
        }
      }
      state.search.total = state.order.length;
      sortSearchResults();
      renderSearchMeta();
      renderSearchResults();
    } else if (payload.type === "done") {
      finishSearch();
    } else if (payload.type === "error") {
      finishSearch(payload.message);
    }
  };

  es.onerror = () => {
    if (!state.search.active) return;
    es.close();
    if (!received) fallbackSearch(keyword);
    else finishSearch("部分音源连接中断");
  };
}

async function fallbackSearch(keyword) {
  try {
    const keys = [...state.enabled].join(",");
    const payload = await api(
      `/api/search?q=${encodeURIComponent(keyword)}&sources=${encodeURIComponent(keys)}&limit=12`
    );
    for (const [k, res] of Object.entries(payload.results || {})) {
      state.search.status[k] = { done: true, count: res.count, error: res.error };
      for (const t of res.tracks || []) {
        if (!state.results.has(t.uid)) {
          state.results.set(t.uid, t);
          state.order.push(t.uid);
        }
      }
    }
    state.search.total = state.order.length;
    sortSearchResults();
    finishSearch();
  } catch (err) {
    finishSearch(err.message);
  }
}

function finishSearch(msg = "") {
  state.search.active = false;
  state.search.done = true;
  state.searchSource?.close();
  state.searchSource = null;
  $("#searchBtn").disabled = false;
  $("#searchBtn").textContent = "搜索";
  renderSearchMeta(msg);
  renderSearchResults();
}

function renderSearchMeta(message = "") {
  const bar = $("#searchMeta");
  bar.replaceChildren();
  if (state.search.active) {
    const done = Object.values(state.search.status).filter((s) => s.done).length;
    bar.append(
      el("span", { class: "spinner" }),
      el("span", { text: `正在搜索「${state.search.keyword}」· 已收到 ${state.search.total} 首 (${done}/${state.enabled.size})` })
    );
  } else if (state.search.done) {
    bar.append(
      el("span", { text: `「${state.search.keyword}」共 ${state.search.total} 首结果` })
    );
    if (message) bar.append(el("span", { text: `· ${message}` }));
  }
}

function renderSearchResults() {
  const box = $("#results");
  box.replaceChildren();
  const list = state.order.map((uid) => state.results.get(uid)).filter(Boolean);

  if (!list.length) {
    box.append(
      el(
        "div",
        { class: "empty-box" },
        icon("search"),
        el("strong", { text: state.search.active ? "正在聚合九大公开音源…" : state.search.done ? "未找到匹配曲目" : "搜索想听的无损音乐" }),
        el("p", { text: state.search.done ? "尝试更换关键词，或点击上方标签开启更多音源。" : "支持多音源同时搜索，点击曲目即可试听，点右侧图标无损下载到本地曲库。" })
      )
    );
    return;
  }

  const frag = document.createDocumentFragment();
  list.forEach((track, idx) => {
    const isPlaying = state.player.current?.uid === track.uid && state.player.current?.kind === "preview";
    const checked = state.selectedSearch.has(track.uid);
    const meta = sourceMeta(track.source);
    const activeJob = state.queue.active.find((j) => j.track?.uid === track.uid);

    const row = el(
      "div",
      { class: `track-item${isPlaying ? " is-playing" : ""}` },
      el(
        "label",
        { class: "track-check-wrap" },
        el("input", {
          type: "checkbox",
          checked,
          "aria-label": `选择 ${track.title}`,
          onChange: (e) => {
            if (e.target.checked) state.selectedSearch.add(track.uid);
            else state.selectedSearch.delete(track.uid);
            updateSelectionBar();
          },
        })
      ),
      el(
        "button",
        {
          type: "button",
          class: "track-art-btn",
          "aria-label": `试听 ${track.title}`,
          onClick: () => playPreviewList(list, idx),
        },
        buildArtNode(track.cover_url, "library", "style-ocean"),
        isPlaying ? el("span", { class: "eq-overlay" }, el("i"), el("i"), el("i")) : null
      ),
      el(
        "button",
        {
          type: "button",
          class: "track-info",
          onClick: () => playPreviewList(list, idx),
        },
        el("span", { class: "track-title", text: track.title }),
        el(
          "span",
          { class: "track-sub" },
          el("span", {
            class: `quality-tag${track.lossless ? " is-lossless" : ""}`,
            text: track.max_quality_label || "标准",
          }),
          el("span", { text: `${track.artist_text}${track.duration ? ` · ${fmtDuration(track.duration)}` : ""}` }),
          el("span", { class: "source-tag", text: meta.short || meta.name })
        )
      ),
      el(
        "div",
        { class: "track-actions" },
        createDownloadRingButton(track)
      )
    );
    frag.append(row);
  });
  box.append(frag);
}

/* ---------- 资料库 Library ---------- */

function filteredLibrary() {
  let list = state.library;
  if (state.libraryTab === "favorites") {
    list = list.filter((i) => i.is_favorite);
  } else if (state.libraryTab === "lossless") {
    list = list.filter(
      (i) =>
        (i.quality || "").toLowerCase() === "flac" ||
        ["flac", "wav", "aiff"].includes((i.ext || "").toLowerCase())
    );
  }
  if (state.libraryFilter) {
    const q = state.libraryFilter.toLowerCase();
    list = list.filter(
      (i) =>
        (i.title || "").toLowerCase().includes(q) ||
        (i.artist_text || "").toLowerCase().includes(q) ||
        (i.album || "").toLowerCase().includes(q)
    );
  }
  return list;
}

function renderLibrary() {
  const st = state.libraryStats;
  $("#libraryStats").textContent = st.count
    ? `${st.count} 首歌曲 · ${fmtBytes(st.size)} · ${st.lossless_count || 0} 首无损`
    : "本地资料库为空";

  const box = $("#libraryList");
  box.replaceChildren();
  const items = filteredLibrary();
  const hint = $("#librarySwipeHint");
  if (hint) hint.hidden = !items.length;

  if (!items.length) {
    box.append(
      el(
        "div",
        { class: "empty-box" },
        icon("library"),
        el("strong", { text: state.library.length ? "没有符合筛选条件的歌曲" : "资料库还没有歌曲" }),
        el("p", { text: state.library.length ? "清除筛选词或切换顶部分类标签。" : "去「搜索」页下载喜欢的无损音乐，它们会自动归档到这里。" }),
        !state.library.length
          ? el("button", { class: "btn-apple-sm", type: "button", text: "去搜索音乐", onClick: () => switchView("search") })
          : null
      )
    );
    return;
  }

  const frag = document.createDocumentFragment();
  items.forEach((item, idx) => {
    frag.append(renderLibraryTrackRow(item, items, idx));
  });
  box.append(frag);
}

function renderLibraryTrackRow(item, listContext, idx, playlistId = null) {
  const isPlaying = state.player.current?.kind === "library" && state.player.current?.id === item.id;
  const isLossless =
    (item.quality || "").toLowerCase() === "flac" ||
    ["flac", "wav", "aiff"].includes((item.ext || "").toLowerCase());
  const checked = state.selectedLibrary.has(item.id);

  const row = el(
    "div",
    { class: `track-item${isPlaying ? " is-playing" : ""}` },
    state.librarySelectMode && playlistId === null
      ? el(
          "label",
          { class: "track-check-wrap" },
          el("input", {
            type: "checkbox",
            checked,
            onChange: (e) => {
              if (e.target.checked) state.selectedLibrary.add(item.id);
              else state.selectedLibrary.delete(item.id);
              updateSelectionBar();
            },
          })
        )
      : null,
    el(
      "button",
      {
        type: "button",
        class: "track-art-btn",
        "aria-label": `播放 ${item.title}`,
        onClick: () => playLibraryList(listContext, idx, false),
      },
      buildArtNode(trackCoverUrl(item), "library", "style-rose"),
      isPlaying ? el("span", { class: "eq-overlay" }, el("i"), el("i"), el("i")) : null
    ),
    el(
      "button",
      {
        type: "button",
        class: "track-info",
        onClick: () => playLibraryList(listContext, idx, false),
      },
      el("span", { class: "track-title", text: item.title }),
      el(
        "span",
        { class: "track-sub" },
        el("span", {
          class: `quality-tag${isLossless ? " is-lossless" : ""}`,
          text: (item.ext || item.quality || "AUDIO").toUpperCase(),
        }),
        el("span", {
          text: `${item.artist_text}${item.duration ? ` · ${fmtDuration(item.duration)}` : ""}${item.size ? ` · ${fmtBytes(item.size)}` : ""}`,
        })
      )
    ),
    el(
      "div",
      { class: "track-actions" },
      el(
        "button",
        {
          type: "button",
          class: `row-icon-btn${item.is_favorite ? " is-accent" : ""}`,
          dataset: { favId: String(item.id) },
          "aria-label": item.is_favorite ? "取消喜欢" : "加入我喜欢",
          onClick: () => toggleFavorite(item.id),
        },
        icon(item.is_favorite ? "heart-fill" : "heart")
      ),
      el(
        "button",
        {
          type: "button",
          class: "row-icon-btn",
          "aria-label": "更多操作",
          onClick: () => openTrackActionSheet(item, playlistId),
        },
        icon("more")
      )
    )
  );

  if (playlistId === "favorites") {
    return makeSwipeableRow(row, {
      label: "取消喜欢",
      onConfirm: () => toggleFavorite(item.id),
    });
  }
  if (typeof playlistId === "number") {
    return makeSwipeableRow(row, {
      label: "移出歌单",
      onConfirm: () => removeTrackFromPlaylist(playlistId, item.id),
    });
  }
  return makeSwipeableRow(row, {
    label: "确认删除",
    onConfirm: () => deleteLibraryItem(item.id),
  });
}

async function toggleFavorite(itemId) {
  try {
    const res = await api(`/api/library/${itemId}/favorite`, { method: "POST" });
    const updated = res.item;
    state.library = state.library.map((i) => (i.id === itemId ? updated : i));
    if (res.stats) state.libraryStats = res.stats;
    if (state.player.current?.kind === "library" && state.player.current.id === itemId) {
      state.player.current.is_favorite = updated.is_favorite;
      syncNowPlayingFavorite();
      pulseIcon($("#npFavoriteBtn"), "is-heart-pop");
    }
    renderHome();
    renderLibrary();
    renderPlaylists();
    if (state.activePlaylistId === "favorites") {
      await openPlaylistDetail("favorites", false);
    }
    // 零弹窗：直接在红心图标上做果冻弹性点亮反馈
    $$(`[data-fav-id="${itemId}"]`).forEach((btn) => pulseIcon(btn, "is-heart-pop"));
  } catch (err) {
    toast("操作失败", err.message, "error");
  }
}

/* ---------- 曲目 iOS Action Sheet（导出 iPhone 文件 / 导入 iTunes / 加入歌单） ---------- */

function openTrackActionSheet(item, inPlaylistId = null) {
  const compat = state.settings?.apple_export_compat || "apple";
  const list = el("div", { class: "action-sheet-list" });

  list.append(
    actionItem("play", "立即播放", `${item.artist_text} · ${(item.ext || "").toUpperCase()}`, () => {
      closeModal();
      playLibraryList([item], 0, false);
    }),
    actionItem("queue", "下一首播放", "插入当前播放队列下一位", () => {
      closeModal();
      insertPlayNext(toQueueEntry(item, "library"));
    }),
    actionItem("list-plus", "添加到歌单…", "加入已建歌单或立即新建歌单", () => {
      closeModal();
      openAddToPlaylistModal([item.id]);
    }),
    actionItem("bell", "截取为 iPhone 铃声 (.m4r)", "自定义起止时间、淡入淡出，直接提取到电脑", () => {
      closeModal();
      openRingtoneTrimmerModal(item);
    }, "is-accent"),
    actionItem("share", "导出到 iPhone「文件」", compat === "apple" ? "自动使用 Apple 兼容格式 (ALAC/MP3)，iOS 可直接播放" : "保留原始无损文件，可存至「文件」或隔空投送", () => {
      closeModal();
      exportTrackToIphoneFiles(item, compat);
    }),
    actionItem("download", "下载原始音频文件", `原文件 (${(item.ext || "").toUpperCase()} · ${fmtBytes(item.size)})`, () => {
      closeModal();
      triggerFileDownload(`/api/library/${item.id}/download?compat=original`);
    }),
    actionItem("itunes", "导入到 iTunes / Apple Music 曲库", "自动转为 Apple Lossless ALAC 并同步至曲库", () => {
      closeModal();
      importTracksToItunes([item.id]);
    })
  );

  if (inPlaylistId && typeof inPlaylistId === "number") {
    list.append(
      actionItem("close", "从此歌单移除", "不会删除本地音频文件", async () => {
        closeModal();
        await removeTrackFromPlaylist(inPlaylistId, item.id);
      }, "is-danger")
    );
  }

  list.append(
    actionItem("trash", "从曲库与磁盘删除", "同时删除同名歌词与封面", async () => {
      closeModal();
      await deleteLibraryItem(item.id);
    }, "is-danger")
  );

  openModal(item.title, list);
}

function actionItem(iconName, title, sub, onClick, extraCls = "") {
  return el(
    "button",
    { type: "button", class: `action-sheet-item ${extraCls}`, onClick },
    icon(iconName),
    el("div", {}, el("span", { text: title }), sub ? el("small", { text: sub }) : null)
  );
}

async function deleteLibraryItem(itemId) {
  try {
    await api(`/api/library/${itemId}?delete_file=true`, { method: "DELETE" });
    state.selectedLibrary.delete(itemId);
    toast("已删除歌曲", "", "success");
    await refreshAllData();
  } catch (err) {
    toast("删除失败", err.message, "error");
  }
}

/* ---------- 导出到 iPhone「文件」 & 导入 iTunes 曲库 ---------- */

function triggerFileDownload(url) {
  const link = el("a", { href: url, download: "" });
  document.body.append(link);
  link.click();
  link.remove();
}

async function exportTrackToIphoneFiles(item, compat = state.settings?.apple_export_compat || "apple") {
  const url = `/api/library/${item.id}/download?compat=${encodeURIComponent(compat)}`;
  // 优先尝试 iOS Safari / PWA 原生分享面板（支持一键「存储到“文件”」与 AirDrop）
  if (isIOS() && navigator.share && navigator.canShare) {
    try {
      toast("正在准备音频文件…", "即将呼出 iOS 分享菜单，选择「存储到“文件”」即可。");
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const converted = res.headers.get("X-MusicDock-Converted") === "alac";
      const ext = converted ? "m4a" : (item.ext || "mp3");
      const fileName = `${item.artist_text} - ${item.title}.${ext}`.replace(/[\\/:*?"<>|]/g, "_");
      const file = new File([blob], fileName, { type: blob.type || "audio/mp4" });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: item.title,
          text: `${item.artist_text} - ${item.title}`,
        });
        toast("已呼出系统文件导出", "选择「存储到“文件”」即保存至 iPhone。", "success");
        return;
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      // 回落到 Safari 直接下载管理器（直接落盘至 iPhone「文件 → 下载项」）
    }
  }
  triggerFileDownload(url);
  toast(
    "正在导出到文件",
    isIOS() ? "文件将自动保存至 iPhone「文件」App →「下载项」。" : "已开始下载音频文件。",
    "success"
  );
}

async function exportSelectedZip(itemIds, name = "MusicDock-iPhone导出", compat = state.settings?.apple_export_compat || "apple") {
  if (!itemIds.length) {
    toast("没有可导出的歌曲");
    return;
  }
  try {
    toast("正在打包 ZIP…", `共 ${itemIds.length} 首歌曲（含歌词与 M3U8）`);
    const res = await fetch("/api/export/zip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item_ids: itemIds, compat, include_lrc: true, name }),
    });
    if (!res.ok) throw new Error(`导出失败 (${res.status})`);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const link = el("a", { href: blobUrl, download: `${name}.zip` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    toast("导出完成", "在 iPhone「文件」App 中轻点 ZIP 即可解压播放。", "success");
  } catch (err) {
    toast("导出失败", err.message, "error");
  }
}

function openBatchExportDialog() {
  if (!state.library.length) {
    toast("资料库为空", "先去搜索并下载音乐吧。");
    return;
  }
  const compat = state.settings?.apple_export_compat || "apple";
  const body = el(
    "div",
    { class: "action-sheet-list" },
    el("p", {
      style: "margin:0 0 8px;font-size:13.5px;color:var(--text-secondary)",
      text: "在 iPhone 17 上导出后，文件会直接保存在「文件」App 的「下载项」文件夹；ZIP 压缩包轻点即可解压，含同步歌词与 M3U8。",
    }),
    actionItem("share", `打包导出全部曲库 (${state.library.length} 首 · Apple 兼容)`, "FLAC 自动无损转为 ALAC (.m4a)，iPhone 原生直播", () => {
      closeModal();
      exportSelectedZip(state.library.map((i) => i.id), "MusicDock-全部曲库", "apple");
    }, "is-accent"),
    actionItem("download", `打包导出全部曲库 (${state.library.length} 首 · 保留原格式)`, "完整保留原始 FLAC / MP3", () => {
      closeModal();
      exportSelectedZip(state.library.map((i) => i.id), "MusicDock-原文件曲库", "original");
    }),
    actionItem("heart-fill", `仅导出「我喜欢的音乐」(${state.libraryStats.favorites_count || 0} 首)`, "导出收藏夹歌曲", () => {
      closeModal();
      const favIds = state.library.filter((i) => i.is_favorite).map((i) => i.id);
      exportSelectedZip(favIds, "MusicDock-我喜欢的音乐", compat);
    })
  );
  openModal("导出到 iPhone「文件」", body);
}

async function importTracksToItunes(itemIds, playlistId = null) {
  if (!playlistId && (!itemIds || !itemIds.length)) {
    toast("请先选择歌曲");
    return;
  }
  try {
    toast("正在准备导入 iTunes 曲库…", "支持 FLAC 无损转 Apple Lossless (ALAC)");
    const res = await api("/api/itunes/import", {
      method: "POST",
      body: JSON.stringify(playlistId ? { playlist_id: playlistId } : { item_ids: itemIds }),
    });
    const modeText =
      res.mode === "auto_add"
        ? `已成功导入 ${res.imported_count} 首至本机 Apple Music / iTunes 自动添加目录！`
        : res.mode === "applescript"
          ? `已通过 Apple Music 直接导入 ${res.imported_count} 首歌曲！`
          : `已为 ${res.imported_count} 首歌曲生成 iTunes 兼容文件至 ${res.target_dir}`;

    const body = el(
      "div",
      {},
      el("p", { style: "margin:0 0 12px;font-size:14.5px;font-weight:500", text: modeText }),
      res.mode === "staged"
        ? el("p", {
            style: "margin:0 0 14px;font-size:13px;color:var(--text-secondary)",
            text: "当前服务运行在非 macOS/Windows iTunes 主机上：你可以点击下方按钮一键下载 iTunes 兼容导入包（含 ALAC/MP3 + M3U8），在 Mac/PC 上拖入「音乐」App 或 iTunes 即可连同封面歌词完整入库。",
          })
        : null,
      el(
        "div",
        { class: "action-sheet-list" },
        res.mode === "staged"
          ? actionItem("download", "下载 iTunes 兼容导入包 (.zip)", "拖入 Mac 音乐 App 或 Windows iTunes 即可自动识别封面与歌词", () => {
              closeModal();
              if (playlistId) {
                triggerFileDownload(`/api/playlists/${playlistId}/export?compat=apple&include_lrc=true`);
              } else {
                exportSelectedZip(itemIds, "MusicDock-iTunes导入包", "apple");
              }
            }, "is-accent")
          : null
      )
    );
    openModal("导入 iTunes 音乐库", body, el("button", { class: "btn-apple-primary", type: "button", text: "完成", onClick: closeModal }));
  } catch (err) {
    toast("导入 iTunes 失败", err.message, "error");
  }
}

/* ---------- 自定义歌单管理 ---------- */

function makePlaylistCard(pl, compact = false) {
  return el(
    "button",
    {
      type: "button",
      class: compact ? "album-card" : "playlist-card",
      onClick: () => {
        switchView("playlists");
        openPlaylistDetail(pl.id);
      },
    },
    el("div", { class: compact ? "album-card-art" : "playlist-card-art" }, buildPlaylistCoverNode(pl)),
    el("span", { class: compact ? "album-card-title" : "playlist-card-title", text: pl.name }),
    el("span", {
      class: compact ? "album-card-sub" : "playlist-card-meta",
      text: `${pl.track_count || 0} 首歌曲`,
    })
  );
}

function renderPlaylists() {
  const container = $("#playlistGrid");
  container.replaceChildren();

  const favCount = state.libraryStats.favorites_count || 0;
  container.append(
    el(
      "button",
      {
        type: "button",
        class: "playlist-fav-hero",
        onClick: () => {
          switchView("playlists");
          openPlaylistDetail("favorites");
        },
      },
      el("div", { class: "playlist-fav-art" }, buildPlaylistCoverNode({ id: "favorites", cover_style: "rose" })),
      el(
        "div",
        { class: "track-info" },
        el("span", { class: "track-title", style: "font-size:16.5px;font-weight:700", text: "我喜欢的音乐" }),
        el("span", { class: "track-sub", text: `${favCount} 首收藏曲目` })
      ),
      icon("chevron-right", "chevron")
    )
  );

  const hint = $("#playlistsSwipeHint");
  if (!state.playlists.length) {
    if (hint) hint.hidden = true;
    container.append(
      el(
        "div",
        { class: "track-list-card" },
        el(
          "div",
          { class: "empty-box" },
          icon("playlists"),
          el("strong", { text: "还没有自建歌单" }),
          el("p", { text: "点右上角「+」即可创建你的专属歌单，支持向左滑删除。" }),
          el("button", { class: "btn-apple-sm", type: "button", text: "新建歌单", onClick: () => openCreatePlaylistModal() })
        )
      )
    );
    return;
  }

  if (hint) hint.hidden = false;
  const listCard = el("div", { class: "track-list-card" });
  for (const pl of state.playlists) {
    const row = el(
      "div",
      { class: "track-item" },
      el(
        "button",
        {
          type: "button",
          class: "playlist-row-art",
          "aria-label": `打开歌单 ${pl.name}`,
          onClick: () => {
            switchView("playlists");
            openPlaylistDetail(pl.id);
          },
        },
        buildPlaylistCoverNode(pl)
      ),
      el(
        "button",
        {
          type: "button",
          class: "track-info",
          onClick: () => {
            switchView("playlists");
            openPlaylistDetail(pl.id);
          },
        },
        el("span", { class: "track-title", style: "font-weight:600", text: pl.name }),
        el("span", {
          class: "track-sub",
          text: `${pl.track_count || 0} 首歌曲${pl.description ? ` · ${pl.description}` : ""}`,
        })
      ),
      icon("chevron-right", "chevron")
    );
    listCard.append(
      makeSwipeableRow(row, {
        label: "确认删除",
        onConfirm: () => deletePlaylistById(pl.id, pl.name),
      })
    );
  }
  container.append(listCard);
}

async function deletePlaylistById(playlistId, name = "") {
  try {
    await api(`/api/playlists/${playlistId}`, { method: "DELETE" });
    if (state.activePlaylistId === playlistId) {
      state.activePlaylistId = null;
      state.activePlaylistDetail = null;
      $("#playlistDetailView").hidden = true;
      $("#playlistsOverview").hidden = false;
    }
    toast("已删除歌单", name, "success");
    await refreshAllData();
  } catch (err) {
    toast("删除失败", err.message, "error");
  }
}

function renderSidebarPlaylists() {
  const box = $("#sidebarPlaylists");
  if (!box) return;
  box.replaceChildren();
  box.append(
    el(
      "button",
      {
        type: "button",
        class: "sidebar-pl-btn",
        onClick: () => {
          switchView("playlists");
          openPlaylistDetail("favorites");
        },
      },
      el("span", { text: "♥ 我喜欢的音乐" }),
      el("small", { text: String(state.libraryStats.favorites_count || 0) })
    )
  );
  for (const pl of state.playlists) {
    box.append(
      el(
        "button",
        {
          type: "button",
          class: "sidebar-pl-btn",
          onClick: () => {
            switchView("playlists");
            openPlaylistDetail(pl.id);
          },
        },
        el("span", { text: pl.name }),
        el("small", { text: String(pl.track_count || 0) })
      )
    );
  }
}

async function openPlaylistDetail(playlistId, updateHash = true) {
  state.activePlaylistId = playlistId;
  $("#playlistsOverview").hidden = true;
  $("#playlistDetailView").hidden = false;
  if (updateHash) {
    history.replaceState(null, "", `#playlist/${playlistId}`);
  }

  let detail;
  if (playlistId === "favorites") {
    const items = state.library.filter((i) => i.is_favorite);
    detail = {
      id: "favorites",
      name: "我喜欢的音乐",
      description: "你在资料库中点亮红心的所有本地无损曲目",
      cover_style: "rose",
      items,
      track_count: items.length,
      total_duration: items.reduce((acc, i) => acc + (Number(i.duration) || 0), 0),
    };
  } else {
    try {
      const res = await api(`/api/playlists/${playlistId}`);
      detail = res.playlist;
    } catch (err) {
      toast("歌单加载失败", err.message, "error");
      $("#playlistBackBtn").click();
      return;
    }
  }

  state.activePlaylistDetail = detail;
  $("#playlistAddTracksBtn").hidden = playlistId === "favorites";
  $("#playlistMoreBtn").hidden = playlistId === "favorites";

  const hero = $("#playlistDetailHero");
  hero.replaceChildren(
    el("div", { class: "playlist-hero-art" }, buildPlaylistCoverNode(detail)),
    el("h2", { text: detail.name }),
    detail.description ? el("p", { text: detail.description }) : null,
    el("p", {
      text: `${detail.track_count || 0} 首歌曲${detail.total_duration ? ` · 共 ${fmtDuration(detail.total_duration)}` : ""}`,
    })
  );

  const listBox = $("#playlistTracksList");
  listBox.replaceChildren();
  const items = detail.items || [];
  if (!items.length) {
    listBox.append(
      el(
        "div",
        { class: "empty-box" },
        icon("playlists"),
        el("strong", { text: "歌单里还没有歌曲" }),
        el("p", {
          text:
            playlistId === "favorites"
              ? "在资料库中轻点任意歌曲右侧的红心即可收藏到这里。"
              : "点击上方「添加歌曲」，从本地曲库中挑选歌曲加入此歌单。",
        })
      )
    );
    return;
  }

  const frag = document.createDocumentFragment();
  items.forEach((item, idx) => {
    frag.append(renderLibraryTrackRow(item, items, idx, playlistId));
  });
  listBox.append(frag);
}

function openCreatePlaylistModal(initialItemIds = [], editPlaylist = null) {
  let chosenStyle = editPlaylist?.cover_style || "rose";
  const nameInput = el("input", {
    class: "ios-input",
    type: "text",
    placeholder: "例如：深夜兜风、Hi-Res 无损精选",
    value: editPlaylist?.name || "",
    maxlength: "80",
  });
  const descInput = el("input", {
    class: "ios-input",
    type: "text",
    placeholder: "添加一段简介（可选）",
    value: editPlaylist?.description || "",
    maxlength: "300",
  });

  const swatches = el("div", { class: "style-swatches" });
  const renderSwatches = () => {
    swatches.replaceChildren();
    for (const s of PLAYLIST_STYLES) {
      swatches.append(
        el("button", {
          type: "button",
          class: `swatch-btn style-${s.key}${chosenStyle === s.key ? " is-active" : ""}`,
          title: s.label,
          "aria-label": s.label,
          onClick: () => {
            chosenStyle = s.key;
            renderSwatches();
          },
        })
      );
    }
  };
  renderSwatches();

  const body = el(
    "div",
    {},
    el("div", { class: "modal-field" }, el("label", { text: "歌单名称" }), nameInput),
    el("div", { class: "modal-field" }, el("label", { text: "歌单简介" }), descInput),
    el("div", { class: "modal-field" }, el("label", { text: "封面主题色" }), swatches)
  );

  const submit = async () => {
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      toast("请输入歌单名称", "", "error");
      return;
    }
    try {
      if (editPlaylist) {
        await api(`/api/playlists/${editPlaylist.id}`, {
          method: "PUT",
          body: JSON.stringify({ name, description: descInput.value.trim(), cover_style: chosenStyle }),
        });
        toast("歌单已更新", name, "success");
      } else {
        await api("/api/playlists", {
          method: "POST",
          body: JSON.stringify({
            name,
            description: descInput.value.trim(),
            cover_style: chosenStyle,
            item_ids: initialItemIds,
          }),
        });
        if (initialItemIds.length) {
          flashAddedIcon($("#npAddToPlaylistBtn"), "list-plus");
          pulseIcon($('.tab-item[data-view="playlists"]'), "is-added-pop");
        }
      }
      closeModal();
      await refreshAllData();
    } catch (err) {
      toast("操作失败", err.message, "error");
    }
  };

  openModal(
    editPlaylist ? "编辑歌单" : "新建歌单",
    body,
    el("button", { class: "btn-apple-secondary", type: "button", text: "取消", onClick: closeModal }),
    el("button", { class: "btn-apple-primary", type: "button", text: editPlaylist ? "保存" : "创建", onClick: submit })
  );
  setTimeout(() => nameInput.focus(), 60);
}

function openAddToPlaylistModal(itemIds) {
  const list = el("div", { class: "action-sheet-list" });
  list.append(
    actionItem("plus", "新建歌单并加入…", `将所选 ${itemIds.length} 首放入新歌单`, () => {
      closeModal();
      openCreatePlaylistModal(itemIds);
    }, "is-accent")
  );
  for (const pl of state.playlists) {
    const rowBtn = actionItem("playlists", pl.name, `${pl.track_count || 0} 首歌曲`, async () => {
      try {
        await api(`/api/playlists/${pl.id}/items`, {
          method: "POST",
          body: JSON.stringify({ item_ids: itemIds }),
        });
        // 零弹窗：直接在歌单图标及播放器加歌单图标上点亮对号反馈
        const firstSvg = rowBtn.querySelector("svg");
        if (firstSvg) firstSvg.replaceWith(icon("check"));
        rowBtn.classList.add("is-added-pop");
        flashAddedIcon($("#npAddToPlaylistBtn"), "list-plus");
        pulseIcon($('.tab-item[data-view="playlists"]'), "is-added-pop");
        setTimeout(async () => {
          closeModal();
          await refreshAllData();
        }, 260);
      } catch (err) {
        toast("加入失败", err.message, "error");
      }
    });
    list.append(rowBtn);
  }
  openModal("添加到歌单", list);
}

function openAddTracksToActivePlaylistModal() {
  const pl = state.activePlaylistDetail;
  if (!pl || typeof pl.id !== "number") return;
  const existing = new Set((pl.items || []).map((i) => i.id));
  const candidates = state.library.filter((i) => !existing.has(i.id));
  if (!candidates.length) {
    toast("没有可添加的新歌曲", "资料库中的所有歌曲都已在此歌单中，或曲库为空。");
    return;
  }
  const picked = new Set();
  const list = el("div", { class: "action-sheet-list" });
  for (const item of candidates) {
    const chk = el("input", {
      type: "checkbox",
      style: "width:20px;height:20px;accent-color:var(--accent)",
      onChange: (e) => {
        if (e.target.checked) picked.add(item.id);
        else picked.delete(item.id);
      },
    });
    list.append(
      el(
        "label",
        { class: "action-sheet-item", style: "cursor:pointer" },
        chk,
        el("div", {}, el("span", { text: item.title }), el("small", { text: item.artist_text }))
      )
    );
  }
  openModal(
    `添加歌曲到「${pl.name}」`,
    list,
    el("button", { class: "btn-apple-secondary", type: "button", text: "取消", onClick: closeModal }),
    el("button", {
      class: "btn-apple-primary",
      type: "button",
      text: "确认添加",
      onClick: async () => {
        if (!picked.size) {
          toast("请至少选择一首歌曲");
          return;
        }
        try {
          await api(`/api/playlists/${pl.id}/items`, {
            method: "POST",
            body: JSON.stringify({ item_ids: [...picked] }),
          });
          closeModal();
          flashAddedIcon($("#playlistAddTracksBtn"), "plus", "加歌");
          await refreshAllData();
        } catch (err) {
          toast("添加失败", err.message, "error");
        }
      },
    })
  );
}

function openPlaylistMenuModal() {
  const pl = state.activePlaylistDetail;
  if (!pl || typeof pl.id !== "number") return;
  const list = el(
    "div",
    { class: "action-sheet-list" },
    actionItem("playlists", "编辑歌单名称与封面色", "", () => {
      closeModal();
      openCreatePlaylistModal([], pl);
    }),
    actionItem("share", "导出歌单到 iPhone「文件」(.zip)", "含音频、同步歌词与 M3U8 列表", () => {
      closeModal();
      exportActivePlaylistZip();
    }, "is-accent"),
    actionItem("itunes", "整张歌单导入 iTunes 曲库", "自动处理格式兼容性", () => {
      closeModal();
      importActivePlaylistToItunes();
    }),
    actionItem("trash", "删除此歌单", "仅删除歌单分类，不删除本地歌曲文件", async () => {
      try {
        await api(`/api/playlists/${pl.id}`, { method: "DELETE" });
        closeModal();
        state.activePlaylistId = null;
        state.activePlaylistDetail = null;
        $("#playlistDetailView").hidden = true;
        $("#playlistsOverview").hidden = false;
        toast("歌单已删除", pl.name, "success");
        await refreshAllData();
      } catch (err) {
        toast("删除失败", err.message, "error");
      }
    }, "is-danger")
  );
  openModal(pl.name, list);
}

async function removeTrackFromPlaylist(playlistId, itemId) {
  try {
    await api(`/api/playlists/${playlistId}/items/${itemId}`, { method: "DELETE" });
    toast("已从歌单移除");
    await refreshAllData();
  } catch (err) {
    toast("移除失败", err.message, "error");
  }
}

function exportActivePlaylistZip() {
  const pl = state.activePlaylistDetail;
  if (!pl || !(pl.items || []).length) {
    toast("歌单为空", "先添加几首歌曲再导出。");
    return;
  }
  const compat = state.settings?.apple_export_compat || "apple";
  if (typeof pl.id === "number") {
    triggerFileDownload(`/api/playlists/${pl.id}/export?compat=${compat}&include_lrc=true`);
    toast("正在导出歌单 ZIP", "iPhone「文件」App 轻点即可解压播放。", "success");
  } else {
    exportSelectedZip(pl.items.map((i) => i.id), pl.name, compat);
  }
}

function importActivePlaylistToItunes() {
  const pl = state.activePlaylistDetail;
  if (!pl || !(pl.items || []).length) {
    toast("歌单为空");
    return;
  }
  if (typeof pl.id === "number") {
    importTracksToItunes([], pl.id);
  } else {
    importTracksToItunes(pl.items.map((i) => i.id));
  }
}

/* ---------- 外部平台歌单导入（网易云 / 酷我 / QQ） ---------- */

function openExternalPlaylistModal() {
  const input = el("input", {
    class: "ios-input",
    type: "url",
    placeholder: "粘贴网易云 / 酷我 / QQ 音乐公开歌单链接",
  });
  const autoCreatePl = el("input", {
    type: "checkbox",
    checked: true,
    style: "width:18px;height:18px;accent-color:var(--accent)",
  });
  const previewBox = el("div", { style: "margin-top:12px" });
  let parsed = null;

  const parseBtn = el("button", {
    class: "btn-apple-primary",
    type: "button",
    text: "解析歌单",
    onClick: async () => {
      const url = input.value.trim();
      if (!url) {
        input.focus();
        return;
      }
      parseBtn.disabled = true;
      parseBtn.textContent = "解析中…";
      try {
        parsed = await api("/api/playlist", { method: "POST", body: JSON.stringify({ url }) });
        previewBox.replaceChildren(
          el("div", { class: "queue-card" },
            el("strong", { text: `${parsed.title || "外部歌单"} (${(parsed.tracks || []).length} 首)` }),
            el("span", { style: "font-size:12.5px;color:var(--text-secondary)", text: "解析成功！点击下方按钮批量无损入队下载。" })
          )
        );
        dlBtn.hidden = false;
      } catch (err) {
        toast("解析失败", err.message, "error");
      } finally {
        parseBtn.disabled = false;
        parseBtn.textContent = "解析歌单";
      }
    },
  });

  const dlBtn = el("button", {
    class: "btn-apple-primary",
    type: "button",
    text: "全部下载并建歌单",
    hidden: true,
    onClick: async () => {
      if (!parsed?.tracks?.length) return;
      let targetPlId = null;
      if (autoCreatePl.checked) {
        try {
          const created = await api("/api/playlists", {
            method: "POST",
            body: JSON.stringify({ name: parsed.title || "导入歌单", cover_style: "ocean" }),
          });
          targetPlId = created.playlist.id;
        } catch {
          targetPlId = null;
        }
      }
      await enqueueTracks(parsed.tracks.slice(0, 100), targetPlId);
      closeModal();
      openQueueSheet();
    },
  });

  const body = el(
    "div",
    {},
    el("div", { class: "modal-field" }, el("label", { text: "歌单链接" }), input),
    el(
      "label",
      { style: "display:flex;align-items:center;gap:8px;font-size:13.5px;cursor:pointer" },
      autoCreatePl,
      el("span", { text: "下载完成后自动同步归入新建的本地歌单" })
    ),
    previewBox
  );

  openModal("导入外部公开歌单", body, parseBtn, dlBtn);
  setTimeout(() => input.focus(), 60);
}

/* ---------- 多选浮动条 ---------- */

function updateSelectionBar() {
  const bar = $("#selectionBar");
  const actions = $("#selectionActions");
  actions.replaceChildren();

  if (state.view === "search" && state.selectedSearch.size > 0) {
    bar.hidden = false;
    $("#selectionCount").textContent = String(state.selectedSearch.size);
    actions.append(
      el("button", {
        type: "button",
        class: "btn-apple-secondary",
        style: "height:34px;font-size:13px",
        text: "清空",
        onClick: () => {
          state.selectedSearch.clear();
          renderSearchResults();
          updateSelectionBar();
        },
      }),
      el("button", {
        type: "button",
        class: "btn-apple-sm",
        text: "批量下载",
        onClick: () => {
          const tracks = [...state.selectedSearch].map((uid) => state.results.get(uid)).filter(Boolean);
          enqueueTracks(tracks);
          state.selectedSearch.clear();
          renderSearchResults();
          updateSelectionBar();
        },
      })
    );
    return;
  }

  if (state.view === "library" && state.librarySelectMode && state.selectedLibrary.size > 0) {
    bar.hidden = false;
    const ids = [...state.selectedLibrary];
    $("#selectionCount").textContent = String(ids.length);
    actions.append(
      el("button", {
        type: "button",
        class: "btn-apple-sm",
        text: "加歌单",
        onClick: () => openAddToPlaylistModal(ids),
      }),
      el("button", {
        type: "button",
        class: "btn-apple-sm",
        text: "导出文件",
        onClick: () => exportSelectedZip(ids, "MusicDock-精选导出"),
      }),
      el("button", {
        type: "button",
        class: "btn-apple-sm",
        text: "导 iTunes",
        onClick: () => importTracksToItunes(ids),
      })
    );
    return;
  }

  bar.hidden = true;
}

/* ---------- 下载队列与 SSE 实时事件（零弹窗，圆形玻璃进度环实时驱动） ---------- */

async function enqueueTracks(tracks, playlistId = null) {
  if (!tracks.length) return;
  try {
    const res = await api("/api/downloads", {
      method: "POST",
      body: JSON.stringify({
        items: tracks.map((t) => ({ uid: t.uid, ...t })),
        quality: state.quality,
        playlist_id: playlistId,
      }),
    });
    for (const job of res.jobs || []) {
      mergeQueueJob(job);
      updateDownloadRingsForUid(job.track?.uid);
    }
    renderQueue();
  } catch (err) {
    for (const t of tracks) updateDownloadRingsForUid(t.uid);
    toast("下载未能启动", err.message, "error");
  }
}

function connectEvents() {
  if (state.eventSource) {
    try { state.eventSource.close(); } catch { /* ignore */ }
    state.eventSource = null;
  }
  const es = new EventSource("/api/events");
  state.eventSource = es;
  es.onmessage = (e) => {
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (ev.type === "snapshot") {
      state.queue = ev.data || { active: [], recent: [] };
      renderQueue();
      syncAllDownloadRings();
    } else if (ev.type === "job") {
      mergeQueueJob(ev.job);
      renderQueue();
      updateDownloadRingsForUid(ev.job?.track?.uid);
    } else if (ev.type === "job_deleted") {
      state.queue.recent = (state.queue.recent || []).filter((j) => j.id !== ev.job_id);
      renderQueue();
    } else if (ev.type === "history_cleared") {
      state.queue.recent = [];
      renderQueue();
    } else if (ev.type === "library") {
      // 下载完成后绝不弹出提示框：直接点亮玻璃光晕圆环中的红色对号
      if (ev.item?.uid) {
        state.libraryUids.add(ev.item.uid);
        updateDownloadRingsForUid(ev.item.uid);
      }
      const autoPlayMatch =
        state.autoPlayUidOnDownload && ev.item?.uid === state.autoPlayUidOnDownload;
      if (autoPlayMatch) {
        state.autoPlayUidOnDownload = null;
        hidePreviewFallbackBanner();
        playLibraryList([ev.item], 0, false);
      }
      refreshAllData();
    }
  };
  es.onerror = () => {
    es.close();
    if (state.eventSource === es) {
      state.eventSource = null;
      setTimeout(connectEvents, 3500);
    }
  };
}

function mergeQueueJob(job) {
  if (!job) return;
  state.queue.active = (state.queue.active || []).filter((j) => j.id !== job.id);
  state.queue.recent = (state.queue.recent || []).filter((j) => j.id !== job.id);
  if (ACTIVE_STATES.has(job.status)) {
    state.queue.active.unshift(job);
  } else {
    state.queue.recent.unshift(job);
    state.queue.recent = state.queue.recent.slice(0, 50);
  }
}

async function deleteDownloadHistory(jobId) {
  try {
    await api(`/api/downloads/history/${encodeURIComponent(jobId)}`, { method: "DELETE" });
    state.queue.recent = (state.queue.recent || []).filter((j) => j.id !== jobId);
    renderQueue();
    syncAllDownloadRings();
  } catch (err) {
    toast("删除记录失败", err.message, "error");
  }
}

async function clearDownloadHistory() {
  try {
    await api("/api/downloads/history", { method: "DELETE" });
    state.queue.recent = [];
    renderQueue();
    syncAllDownloadRings();
  } catch (err) {
    toast("清空记录失败", err.message, "error");
  }
}

function renderQueue() {
  const active = state.queue.active || [];
  const recent = state.queue.recent || [];
  const count = active.length;
  for (const id of ["#homeQueueCount", "#searchQueueCount", "#sidebarQueueCount"]) {
    const node = $(id);
    if (!node) continue;
    node.hidden = count === 0;
    node.textContent = String(count);
  }
  $("#queueSummary").textContent = count
    ? `${count} 首进行中 · ${recent.length} 条记录`
    : recent.length
      ? `下载记录 ${recent.length} 条`
      : "当前没有任务";

  const clearBtn = $("#clearQueueHistoryBtn");
  if (clearBtn) clearBtn.hidden = recent.length === 0;
  const qHint = $("#queueSwipeHint");
  if (qHint) qHint.hidden = recent.length === 0;

  const activeBox = $("#queueActive");
  activeBox.replaceChildren();
  if (!active.length) {
    activeBox.append(el("p", { style: "margin:4px 0;font-size:13px;color:var(--text-secondary)", text: "暂无进行中的下载" }));
  } else {
    for (const job of active) {
      const card = el(
        "div",
        { class: "queue-card" },
        el(
          "div",
          { class: "queue-card-top" },
          el("strong", { text: `${job.track?.title || "曲目"} · ${job.track?.artist_text || ""}` }),
          el("button", {
            type: "button",
            class: "text-link",
            style: "font-size:12.5px",
            text: "取消",
            onClick: () => api(`/api/downloads/${job.id}`, { method: "DELETE" }).catch(() => {}),
          })
        ),
        el("div", { class: "progress-bar" }, el("i", { style: `width:${job.percent || 4}%` })),
        el(
          "div",
          { class: "queue-card-sub" },
          el("span", { text: `${job.status_text} ${Math.round(job.percent || 0)}%` }),
          el("span", { text: fmtSpeed(job.speed) })
        )
      );
      activeBox.append(
        makeSwipeableRow(card, {
          label: "取消下载",
          onConfirm: () => api(`/api/downloads/${job.id}`, { method: "DELETE" }).catch(() => {}),
        })
      );
    }
  }

  const recentBox = $("#queueRecent");
  recentBox.replaceChildren();
  if (!recent.length) {
    recentBox.append(el("p", { style: "margin:4px 0;font-size:13px;color:var(--text-secondary)", text: "暂无下载记录" }));
  } else {
    for (const job of recent) {
      const card = el(
        "div",
        { class: "queue-card" },
        el(
          "div",
          { class: "queue-card-top" },
          el("strong", { text: job.track?.title || "曲目" }),
          el("span", {
            class: `status-tag${job.status === "done" ? " is-ok" : ""}`,
            text: job.status === "done" ? (job.quality_label || "已完成") : job.status_text,
          })
        ),
        el(
          "div",
          { class: "queue-card-sub" },
          el("span", { text: job.error || job.note || job.track?.artist_text || "" })
        )
      );
      recentBox.append(
        makeSwipeableRow(card, {
          label: "确认删除",
          onConfirm: () => deleteDownloadHistory(job.id),
        })
      );
    }
  }
}

function openQueueSheet() {
  $("#scrim").hidden = false;
  $("#queueSheet").classList.add("is-open");
  $("#queueSheet").setAttribute("aria-hidden", "false");
}

function closeQueueSheet() {
  $("#scrim").hidden = true;
  $("#queueSheet").classList.remove("is-open");
  $("#queueSheet").setAttribute("aria-hidden", "true");
}

/* ---------- iPhone 17 主屏幕安装指南 & 局域网连接弹窗 ---------- */

async function openIphoneGuideModal() {
  if (deferredInstallPrompt) {
    try {
      deferredInstallPrompt.prompt();
      const res = await deferredInstallPrompt.userChoice;
      if (res?.outcome === "accepted") {
        $("#pwaBanner").hidden = true;
        toast("正在安装 CloudMusic", "", "success");
      }
      deferredInstallPrompt = null;
      return;
    } catch {
      /* 回落到引导面板 */
    }
  }

  const ua = navigator.userAgent || "";
  const isHarmony = /HarmonyOS|HMSCore|HuaweiBrowser/i.test(ua);
  const isAndroid = /Android/i.test(ua) && !isHarmony;
  const steps = isIOS()
    ? [
        guideStep("1", "用 Safari 打开本页", "支持各型号 iPhone 与 iPad"),
        guideStep("2", "点底部「分享」→「添加到主屏幕」", "桌面图标全屏独立运行"),
      ]
    : isHarmony
      ? [
          guideStep("1", "点浏览器底部「菜单 / ⋮」", "鸿蒙浏览器 / 华为浏览器"),
          guideStep("2", "选择「添加至桌面 / 安装应用」", "桌面图标全屏独立运行"),
        ]
      : isAndroid
        ? [
            guideStep("1", "点浏览器右上角「⋮」菜单", "Chrome / Edge / 系统浏览器"),
            guideStep("2", "选择「安装应用 / 添加到主屏幕」", "桌面图标全屏独立运行"),
          ]
        : [
            guideStep("1", "iPhone / iPad", "Safari 分享 → 添加到主屏幕"),
            guideStep("2", "安卓 / 鸿蒙", "浏览器菜单 → 安装应用 / 添加至桌面"),
          ];

  const body = el(
    "div",
    {},
    el("div", { class: "guide-steps" }, ...steps),
    el(
      "div",
      { class: "lan-url-box", style: "margin-top:12px" },
      el("span", { text: location.origin }),
      el("button", {
        type: "button",
        class: "btn-apple-sm",
        text: "复制链接",
        onClick: async () => {
          try {
            await navigator.clipboard.writeText(location.origin);
            toast("已复制链接", "", "success");
          } catch {
            toast("请手动复制", location.origin);
          }
        },
      })
    )
  );

  openModal(
    "添加到主屏幕",
    body,
    el("button", { class: "btn-apple-primary", type: "button", text: "完成", onClick: closeModal })
  );
}

function guideStep(num, title, desc) {
  return el(
    "div",
    { class: "guide-step" },
    el("span", { class: "guide-num", text: num }),
    el("div", {}, el("strong", { style: "display:block;font-size:14px", text: title }), el("span", { style: "font-size:12.5px;color:var(--text-secondary)", text: desc }))
  );
}

/* ---------- 完整播放引擎 + 播放模式切换 + 歌词 + MediaSession ---------- */

function toQueueEntry(item, kind) {
  if (kind === "library") {
    return {
      kind: "library",
      id: item.id,
      uid: item.uid || `lib:${item.id}`,
      title: item.title,
      artist_text: item.artist_text,
      album: item.album || "",
      duration: Number(item.duration) || 0,
      quality: (item.ext || item.quality || "AUDIO").toUpperCase(),
      is_favorite: Boolean(item.is_favorite),
      cover_url: `/api/library/${item.id}/cover?inline=1`,
      stream_url: `/api/library/${item.id}/stream`,
      lyrics_url: `/api/library/${item.id}/lyrics`,
      ext: item.ext,
      size: item.size,
    };
  }
  return {
    kind: "preview",
    id: null,
    uid: item.uid,
    source: item.source,
    source_id: item.source_id,
    title: item.title,
    artist_text: item.artist_text,
    album: item.album || "",
    duration: Number(item.duration) || 0,
    quality: `试听 · ${item.max_quality_label || "标准"}`,
    is_favorite: false,
    cover_url: item.cover_url || "",
    stream_url: `/api/preview/${encodeURIComponent(item.uid)}`,
    lyrics_url: `/api/lyrics/${encodeURIComponent(item.uid)}`,
    raw: item,
  };
}

function playLibraryList(items, startIndex = 0, shuffle = false) {
  if (!items || !items.length) {
    toast("没有可播放的歌曲", "请先搜索并下载喜欢的音乐。");
    return;
  }
  const entries = items.map((i) => toQueueEntry(i, "library"));
  if (shuffle) {
    state.player.mode = "shuffle";
    localStorage.setItem("musicdock.playmode", "shuffle");
    syncPlayModeUI();
    startIndex = Math.floor(Math.random() * entries.length);
  }
  state.player.queue = entries;
  playQueueAt(startIndex);
}

function playPreviewList(tracks, startIndex = 0) {
  if (!tracks || !tracks.length) return;
  state.player.queue = tracks.map((t) => toQueueEntry(t, "preview"));
  playQueueAt(startIndex);
  openNowPlaying();
}

function insertPlayNext(entry) {
  if (!state.player.queue.length) {
    state.player.queue = [entry];
    playQueueAt(0);
    return;
  }
  const insertAt = Math.max(0, state.player.index + 1);
  state.player.queue.splice(insertAt, 0, entry);
  renderPlayQueuePane();
  toast("已设为下一首播放", entry.title, "success");
}

function scheduleBackgroundResume() {
  if (state.player.userPaused || !state.player.current) return;
  const now = Date.now();
  if (now - state.player.lastResumeTryAt > 6000) {
    state.player.autoResumeAttempts = 0;
  }
  if (state.player.autoResumeAttempts >= 3) return;
  state.player.autoResumeAttempts += 1;
  state.player.lastResumeTryAt = now;
  clearTimeout(state.player.resumeTimer);
  state.player.resumeTimer = setTimeout(() => {
    const audio = $("#audio");
    if (!state.player.userPaused && state.player.current && audio.paused && !audio.ended && !audio.error) {
      audio.play().catch(() => {});
    }
  }, 180);
}

function clearPlayQueue() {
  const audio = $("#audio");
  state.player.userPaused = true;
  clearTimeout(state.player.resumeTimer);
  audio.pause();
  audio.removeAttribute("src");
  state.player.queue = [];
  state.player.index = -1;
  state.player.current = null;
  hidePreviewFallbackBanner();
  $("#miniPlayer").hidden = true;
  document.body.classList.remove("has-mini-player", "is-playing");
  closeNowPlaying();
  renderLibrary();
  renderSearchResults();
  toast("播放队列已清空");
}

function playQueueAt(index) {
  const q = state.player.queue;
  if (!q.length) return;
  const safeIdx = ((index % q.length) + q.length) % q.length;
  state.player.index = safeIdx;
  const entry = q[safeIdx];
  state.player.current = entry;
  state.player.userPaused = false;
  state.player.autoResumeAttempts = 0;
  clearTimeout(state.player.resumeTimer);
  hidePreviewFallbackBanner();

  // 同步发起播放，确保锁屏/熄屏切歌时系统原生音频会话不断线
  const audio = $("#audio");
  audio.src = entry.stream_url;
  audio.play().catch(() => {});

  $("#miniPlayer").hidden = false;
  document.body.classList.add("has-mini-player");
  renderPlayerMetadata();
  renderPlayQueuePane();
  loadLyricsForCurrent(entry);
  updateMediaSession(entry);

  if (state.view === "library") renderLibrary();
  if (state.view === "search") renderSearchResults();
  if (state.view === "playlists" && state.activePlaylistDetail) {
    openPlaylistDetail(state.activePlaylistId, false);
  }
}

function togglePlayback() {
  const audio = $("#audio");
  if (!state.player.current) return;
  if (audio.paused) {
    state.player.userPaused = false;
    state.player.autoResumeAttempts = 0;
    audio.play().catch(() => {});
  } else {
    state.player.userPaused = true;
    clearTimeout(state.player.resumeTimer);
    audio.pause();
  }
}

function playNext(manual = false) {
  const q = state.player.queue;
  if (!q.length) return;
  const mode = state.player.mode;
  if (!manual && mode === "repeat-one") {
    const audio = $("#audio");
    state.player.userPaused = false;
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  if (mode === "shuffle" && q.length > 1) {
    let nextIdx = state.player.index;
    while (nextIdx === state.player.index) {
      nextIdx = Math.floor(Math.random() * q.length);
    }
    playQueueAt(nextIdx);
    return;
  }
  const nextIdx = state.player.index + 1;
  if (nextIdx >= q.length) {
    if (mode === "order" && !manual) {
      state.player.userPaused = true;
      $("#audio").pause();
      return;
    }
    playQueueAt(0);
    return;
  }
  playQueueAt(nextIdx);
}

function playPrev() {
  const audio = $("#audio");
  if (audio.currentTime > 3.5) {
    audio.currentTime = 0;
    if (!audio.paused) updateMediaSessionPosition(true);
    return;
  }
  const q = state.player.queue;
  if (!q.length) return;
  if (state.player.mode === "shuffle" && q.length > 1) {
    playNext(true);
    return;
  }
  playQueueAt(state.player.index - 1);
}

function handleTrackEnded() {
  playNext(false);
}

function cyclePlayMode() {
  const idx = PLAY_MODES.findIndex((m) => m.key === state.player.mode);
  const next = PLAY_MODES[(idx + 1) % PLAY_MODES.length];
  state.player.mode = next.key;
  localStorage.setItem("musicdock.playmode", next.key);
  syncPlayModeUI();
  pulseIcon($("#miniModeBtn"), "icon-spin-pop");
  pulseIcon($("#npModeBtn"), "icon-spin-pop");
}

function syncPlayModeUI() {
  const meta = playModeMeta();
  $("#miniModeBtn").replaceChildren(icon(meta.icon));
  $("#miniModeBtn").title = `播放模式：${meta.label}`;
  $("#npModeBtn").replaceChildren(icon(meta.icon), el("span", { id: "npModeLabel", text: meta.label }));
  $("#npQueueModeBtn").textContent = meta.label;
}

function syncPlayPauseIcons(playing) {
  const ico = playing ? "pause" : "play";
  $("#miniPlayBtn").replaceChildren(icon(ico));
  $("#npPlayBtn").replaceChildren(icon(ico));
}

function renderPlayerMetadata() {
  const cur = state.player.current;
  if (!cur) return;
  $("#miniTitle").textContent = cur.title;
  $("#miniArtist").textContent = cur.artist_text;
  $("#miniCoverWrap").replaceChildren(buildArtNode(cur.cover_url, "library", "style-rose"));

  $("#npTitle").textContent = cur.title;
  $("#npArtist").textContent = cur.artist_text;
  $("#npQualityBadge").textContent = cur.quality || "本地音频";
  $("#npArtworkBox").replaceChildren(buildArtNode(cur.cover_url, "library", "style-rose"));

  $("#npLyricsTitle").textContent = cur.title;
  $("#npLyricsArtist").textContent = cur.artist_text;
  $("#npLyricsCover").replaceChildren(buildArtNode(cur.cover_url, "library", "style-rose"));

  const dlSlot = $("#npDownloadSlot");
  if (dlSlot) {
    if (cur.kind === "preview") {
      dlSlot.hidden = false;
      dlSlot.replaceChildren(createDownloadRingButton(cur.raw || cur, { autoPlayOnDone: true }));
    } else {
      dlSlot.hidden = true;
      dlSlot.replaceChildren();
    }
  }

  const backdrop = $("#npBackdrop");
  backdrop.style.backgroundImage = cur.cover_url ? `url("${cur.cover_url}")` : "none";
  syncNowPlayingFavorite();
}

function syncNowPlayingFavorite() {
  const cur = state.player.current;
  const favBtn = $("#npFavoriteBtn");
  const isFav = Boolean(cur?.is_favorite);
  favBtn.classList.toggle("is-fav", isFav);
  favBtn.replaceChildren(icon(isFav ? "heart-fill" : "heart"));
}

async function toggleCurrentFavorite() {
  const cur = state.player.current;
  if (!cur || cur.kind !== "library") {
    pulseIcon($("#npDownloadSlot .dl-ring-btn"), "is-added-pop");
    return;
  }
  await toggleFavorite(cur.id);
}

function updatePlayerTimeUI() {
  const audio = $("#audio");
  const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (state.player.current?.duration || 0);
  const now = audio.currentTime || 0;
  const ratio = dur > 0 ? Math.min(1, Math.max(0, now / dur)) : 0;

  $("#miniProgressFill").style.width = `${(ratio * 100).toFixed(2)}%`;
  if (!state.player.isSeeking) {
    $("#npSeek").value = String(Math.round(ratio * 1000));
  }
  $("#npTimeNow").textContent = fmtDuration(now);
  $("#npTimeRemain").textContent = `-${fmtDuration(Math.max(0, dur - now))}`;
  syncLyricsHighlight(now);
}

/* ---------- 全屏沉浸式音频律动视觉引擎（不劫持原生 Audio 管线，锁屏熄屏绝不中断） ---------- */

const visualEngine = {
  rafId: 0,
  phase: 0,
};

function startVisualizer() {
  if (visualEngine.rafId || document.hidden) return;

  const auroraCanvas = $("#npAuroraCanvas");
  const specCanvas = $("#npSpectrum");
  const glowEl = $("#npArtworkGlow");
  const aCtx = auroraCanvas ? auroraCanvas.getContext("2d") : null;
  const sCtx = specCanvas ? specCanvas.getContext("2d") : null;

  const draw = () => {
    if (!state.player.npOpen || document.hidden) {
      visualEngine.rafId = 0;
      return;
    }
    const audio = $("#audio");
    const playing = !audio.paused && !audio.ended;
    visualEngine.phase += playing ? 0.036 : 0.008;

    const wx = WUXING_THEMES[resolveWuxingKey()] || WUXING_THEMES.chi;
    const rgb = wx.rgb;

    // 随当前播放进度和曲目节奏产生柔和流体谐波律动，同时让原生 <audio> 保持纯硬件后台输出
    const timeBeat = playing ? (audio.currentTime || 0) * 2.2 : 0;
    const bars = 36;
    const levels = new Float32Array(bars);
    const bass = playing
      ? 0.36 + 0.24 * Math.sin(visualEngine.phase * 2.1 + timeBeat * 0.4)
      : 0.08;

    for (let i = 0; i < bars; i += 1) {
      const center = 1 - Math.abs((i - (bars - 1) / 2) / (bars / 2));
      const wave =
        0.5 +
        0.3 * Math.sin(visualEngine.phase * 2.6 + i * 0.42 + timeBeat * 0.25) +
        0.2 * Math.cos(visualEngine.phase * 1.7 - i * 0.29);
      levels[i] = playing ? Math.max(0.08, center * wave * 0.9) : 0.07;
    }

    // 1. 封面后呼吸光环
    if (glowEl) {
      const scale = 0.88 + bass * 0.36;
      glowEl.style.transform = `scale(${scale.toFixed(3)})`;
      glowEl.style.opacity = String((0.24 + bass * 0.42).toFixed(2));
    }

    // 2. 全屏流体极光画布
    if (aCtx && auroraCanvas) {
      const w = auroraCanvas.clientWidth || 400;
      const h = auroraCanvas.clientHeight || 800;
      if (auroraCanvas.width !== w || auroraCanvas.height !== h) {
        auroraCanvas.width = w;
        auroraCanvas.height = h;
      }
      aCtx.clearRect(0, 0, w, h);
      const t = visualEngine.phase;
      const orbs = [
        { x: w * (0.28 + 0.14 * Math.sin(t * 0.7)), y: h * (0.28 + 0.08 * Math.cos(t * 0.6)), r: Math.max(w, h) * (0.34 + bass * 0.12), a: 0.24 + bass * 0.16 },
        { x: w * (0.74 + 0.12 * Math.cos(t * 0.5)), y: h * (0.52 + 0.1 * Math.sin(t * 0.8)), r: Math.max(w, h) * (0.32 + bass * 0.1), a: 0.18 + bass * 0.14 },
      ];
      for (const orb of orbs) {
        const g = aCtx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
        g.addColorStop(0, `rgba(${rgb}, ${orb.a.toFixed(3)})`);
        g.addColorStop(1, "rgba(0, 0, 0, 0)");
        aCtx.fillStyle = g;
        aCtx.fillRect(0, 0, w, h);
      }
    }

    // 3. 36 段苹果风格圆角音频频谱
    if (sCtx && specCanvas && state.player.npTab === "artwork") {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = specCanvas.clientWidth || 320;
      const ch = specCanvas.clientHeight || 40;
      if (specCanvas.width !== Math.round(cw * dpr) || specCanvas.height !== Math.round(ch * dpr)) {
        specCanvas.width = Math.round(cw * dpr);
        specCanvas.height = Math.round(ch * dpr);
      }
      sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sCtx.clearRect(0, 0, cw, ch);

      const gap = 4;
      const barW = Math.max(2.5, (cw - gap * (bars - 1)) / bars);
      for (let i = 0; i < bars; i += 1) {
        const v = levels[i];
        const barH = Math.max(4, v * (ch - 4));
        const x = i * (barW + gap);
        const y = (ch - barH) / 2;
        const alpha = 0.35 + v * 0.65;
        sCtx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
        sCtx.beginPath();
        sCtx.roundRect(x, y, barW, barH, barW / 2);
        sCtx.fill();
      }
    }

    visualEngine.rafId = requestAnimationFrame(draw);
  };

  visualEngine.rafId = requestAnimationFrame(draw);
}

function stopVisualizer() {
  if (visualEngine.rafId) {
    cancelAnimationFrame(visualEngine.rafId);
    visualEngine.rafId = 0;
  }
}

function openNowPlaying() {
  if (!state.player.current) return;
  state.player.npOpen = true;
  $("#nowPlayingSheet").classList.add("is-open");
  $("#nowPlayingSheet").setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  startVisualizer();
}

function closeNowPlaying() {
  state.player.npOpen = false;
  stopVisualizer();
  $("#nowPlayingSheet").classList.remove("is-open");
  $("#nowPlayingSheet").setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

function switchNpTab(tab) {
  state.player.npTab = tab;
  $("#npPaneArtwork").hidden = tab !== "artwork";
  $("#npPaneLyrics").hidden = tab !== "lyrics";
  $("#npPaneQueue").hidden = tab !== "queue";
  $$(".np-tab-btn").forEach((btn) => btn.classList.toggle("is-active", btn.dataset.npTab === tab));
  if (tab === "queue") renderPlayQueuePane();
}

function renderPlayQueuePane() {
  const q = state.player.queue;
  $("#npQueueMeta").textContent = `${q.length} 首歌曲 · ${playModeMeta().label}`;
  const list = $("#npQueueList");
  list.replaceChildren();
  q.forEach((entry, idx) => {
    const isCur = idx === state.player.index;
    list.append(
      el(
        "div",
        { class: `np-queue-row${isCur ? " is-current" : ""}` },
        el(
          "button",
          {
            type: "button",
            class: "np-queue-row-art",
            onClick: () => playQueueAt(idx),
          },
          buildArtNode(entry.cover_url, "library", "style-rose")
        ),
        el(
          "button",
          {
            type: "button",
            class: "np-queue-row-meta",
            onClick: () => playQueueAt(idx),
          },
          el("strong", { text: entry.title }),
          el("span", { text: entry.artist_text })
        ),
        el(
          "button",
          {
            type: "button",
            class: "np-icon-btn",
            style: "width:30px;height:30px",
            "aria-label": "移除",
            onClick: () => {
              state.player.queue.splice(idx, 1);
              if (idx < state.player.index) state.player.index -= 1;
              else if (idx === state.player.index) {
                if (state.player.queue.length) playQueueAt(Math.min(idx, state.player.queue.length - 1));
                else clearPlayQueue();
                return;
              }
              renderPlayQueuePane();
            },
          },
          icon("close")
        )
      )
    );
  });
}

/* ---------- 同步滚动歌词 ---------- */

function parseLrc(lrcText) {
  const lines = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const raw of String(lrcText || "").split(/\r?\n/)) {
    const times = [];
    let match;
    while ((match = regex.exec(raw)) !== null) {
      const m = Number(match[1]);
      const s = Number(match[2]);
      const ms = match[3] ? Number(match[3].padEnd(3, "0")) : 0;
      times.push(m * 60 + s + ms / 1000);
    }
    const text = raw.replace(regex, "").trim();
    if (!text) continue;
    if (times.length) {
      for (const t of times) lines.push({ time: t, text });
    } else {
      lines.push({ time: -1, text });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines;
}

async function loadLyricsForCurrent(entry) {
  const token = ++state.player.lyrics.token;
  state.player.lyrics.lines = [];
  state.player.lyrics.active = -1;
  const list = $("#npLyricsList");
  list.replaceChildren(el("p", { style: "color:rgba(255,255,255,.55);font-size:15px", text: "正在加载歌词…" }));

  try {
    const payload = await api(entry.lyrics_url);
    if (token !== state.player.lyrics.token) return;
    const rawLrc = payload.lrc || payload.lyrics?.lrc || "";
    const parsed = parseLrc(rawLrc);
    state.player.lyrics.lines = parsed;
    list.replaceChildren();
    if (!parsed.length) {
      list.append(el("p", { style: "color:rgba(255,255,255,.55);font-size:16px", text: "纯音乐或暂无同步歌词" }));
      return;
    }
    parsed.forEach((line, idx) => {
      list.append(
        el("button", {
          type: "button",
          class: "lyric-line",
          dataset: { idx: String(idx) },
          text: line.text,
          onClick: () => {
            if (line.time >= 0) {
              $("#audio").currentTime = line.time;
            }
          },
        })
      );
    });
  } catch {
    if (token !== state.player.lyrics.token) return;
    list.replaceChildren(el("p", { style: "color:rgba(255,255,255,.55);font-size:16px", text: "暂无可用歌词" }));
  }
}

function syncLyricsHighlight(currentTime) {
  const lines = state.player.lyrics.lines;
  if (!lines.length) return;
  let idx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time >= 0 && lines[i].time <= currentTime + 0.15) idx = i;
    else if (lines[i].time > currentTime + 0.15) break;
  }
  if (idx === state.player.lyrics.active) return;
  state.player.lyrics.active = idx;
  const nodes = $$("#npLyricsList .lyric-line");
  nodes.forEach((n, i) => n.classList.toggle("is-active", i === idx));
  if (idx >= 0 && nodes[idx] && state.player.npTab === "lyrics") {
    nodes[idx].scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

/* ---------- iOS 锁屏 / 灵动岛 / 安卓 / 鸿蒙 MediaSession 后台播放控制 ---------- */

function updateMediaSessionPosition(force = false) {
  if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setPositionState !== "function") return;
  const nowTs = Date.now();
  if (!force && nowTs - state.player.lastPosStateAt < 1000) return;
  const audio = $("#audio");
  const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  if (!dur) return;
  state.player.lastPosStateAt = nowTs;
  try {
    navigator.mediaSession.setPositionState({
      duration: dur,
      playbackRate: audio.playbackRate || 1,
      position: Math.min(dur, Math.max(0, audio.currentTime || 0)),
    });
  } catch {
    /* 忽略部分浏览器不支持 */
  }
}

function updateMediaSession(entry) {
  if (!("mediaSession" in navigator)) return;
  try {
    const artwork = entry.cover_url
      ? [
          { src: new URL(entry.cover_url, location.href).href, sizes: "192x192", type: "image/jpeg" },
          { src: new URL(entry.cover_url, location.href).href, sizes: "512x512", type: "image/jpeg" },
        ]
      : [
          { src: `${location.origin}/static/icons/icon-192.png`, sizes: "192x192", type: "image/png" },
          { src: `${location.origin}/static/icons/icon-512.png`, sizes: "512x512", type: "image/png" },
        ];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: entry.title,
      artist: entry.artist_text,
      album: entry.album || "CloudMusic",
      artwork,
    });
    navigator.mediaSession.setActionHandler("play", () => {
      state.player.userPaused = false;
      state.player.autoResumeAttempts = 0;
      $("#audio").play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      state.player.userPaused = true;
      clearTimeout(state.player.resumeTimer);
      $("#audio").pause();
    });
    navigator.mediaSession.setActionHandler("stop", () => {
      state.player.userPaused = true;
      clearTimeout(state.player.resumeTimer);
      $("#audio").pause();
    });
    navigator.mediaSession.setActionHandler("previoustrack", playPrev);
    navigator.mediaSession.setActionHandler("nexttrack", () => playNext(true));
    navigator.mediaSession.setActionHandler("seekto", (d) => {
      const audio = $("#audio");
      if (d.seekTime != null && Number.isFinite(d.seekTime)) {
        audio.currentTime = d.seekTime;
        updateMediaSessionPosition(true);
      }
    });
    navigator.mediaSession.setActionHandler("seekbackward", (d) => {
      const audio = $("#audio");
      audio.currentTime = Math.max(0, (audio.currentTime || 0) - (d.seekOffset || 10));
      updateMediaSessionPosition(true);
    });
    navigator.mediaSession.setActionHandler("seekforward", (d) => {
      const audio = $("#audio");
      const dur = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      audio.currentTime = Math.min(dur, (audio.currentTime || 0) + (d.seekOffset || 10));
      updateMediaSessionPosition(true);
    });
  } catch {
    /* 忽略不支持的浏览器 */
  }
}

/* ---------- iPhone 铃声工坊 (.m4r 截取与提取到电脑) ---------- */

let activeRingtonePreviewAudio = null;
let activeRingtonePreviewTimer = null;

function stopRingtonePreview() {
  if (activeRingtonePreviewTimer) {
    clearInterval(activeRingtonePreviewTimer);
    activeRingtonePreviewTimer = null;
  }
  if (activeRingtonePreviewAudio) {
    try {
      activeRingtonePreviewAudio.pause();
      activeRingtonePreviewAudio.removeAttribute("src");
    } catch {
      /* ignore */
    }
    activeRingtonePreviewAudio = null;
  }
}

function fmtPreciseTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, "0");
  return `${mins}:${rem}`;
}

function renderHomeRingtones() {
  const box = $("#homeRingtonesList");
  const sec = $("#homeRingtonesSection");
  if (!box) return;
  const items = state.ringtones?.items || [];
  const badge = $("#sidebarRingtoneCount");
  if (badge) {
    badge.hidden = items.length === 0;
    badge.textContent = String(items.length);
  }
  const rtStat = $("#statRingtones");
  if (rtStat && !rtStat._countRaf && state.dashboardAnim.played && rtStat.closest(".is-settled")) {
    rtStat.textContent = String(items.length);
  }
  box.replaceChildren();
  if (!items.length) {
    if (sec) sec.hidden = true;
    return;
  }
  if (sec) sec.hidden = false;
  items.slice(0, 5).forEach((rt) => {
    box.append(makeRingtoneRow(rt));
  });
}

function makeRingtoneRow(rt) {
  const encoded = encodeURIComponent(rt.filename);
  const downloadUrl = `/api/ringtones/${encoded}/download`;
  const streamUrl = `/api/ringtones/${encoded}/stream`;
  return el(
    "div",
    { class: "track-item" },
    el(
      "button",
      {
        type: "button",
        class: "track-art-btn",
        "aria-label": `试听铃声 ${rt.name}`,
        onClick: () => playRingtoneStandalone(rt, streamUrl),
      },
      el("div", { class: "art-fallback style-amber" }, icon("bell"))
    ),
    el(
      "button",
      {
        type: "button",
        class: "track-info",
        onClick: () => playRingtoneStandalone(rt, streamUrl),
      },
      el("span", { class: "track-title", text: rt.name }),
      el(
        "span",
        { class: "track-sub" },
        el("span", { class: "quality-tag is-lossless", text: "M4R" }),
        el("span", { text: `${rt.duration}s · ${fmtBytes(rt.size)}` })
      )
    ),
    el(
      "div",
      { class: "track-actions" },
      el(
        "button",
        {
          type: "button",
          class: "row-icon-btn is-accent",
          title: "下载 .m4r 到当前设备",
          "aria-label": `下载 ${rt.name}`,
          onClick: () => {
            triggerFileDownload(downloadUrl);
            toast("开始提取 .m4r 铃声", rt.filename, "success");
          },
        },
        icon("download")
      ),
      el(
        "button",
        {
          type: "button",
          class: "row-icon-btn",
          title: "删除铃声",
          "aria-label": `删除 ${rt.name}`,
          onClick: async () => {
            try {
              await api(`/api/ringtones/${encoded}`, { method: "DELETE" });
              toast("已删除铃声", rt.name);
              await refreshAllData();
              if (!$("#modalLayer").hidden && $("#modalTitle").textContent.includes("铃声工坊")) {
                openRingtoneStudioModal();
              }
            } catch (err) {
              toast("删除失败", err.message, "error");
            }
          },
        },
        icon("trash")
      )
    )
  );
}

function playRingtoneStandalone(rt, streamUrl) {
  stopRingtonePreview();
  const mainAudio = $("#audio");
  if (mainAudio && !mainAudio.paused) {
    state.player.userPaused = true;
    mainAudio.pause();
  }
  const a = new Audio(streamUrl);
  activeRingtonePreviewAudio = a;
  a.play().catch(() => {});
  toast("正在试听 iPhone 铃声", `${rt.name} (${rt.duration}s)`);
}

async function openRingtoneStudioModal() {
  try {
    const rtData = await api("/api/ringtones");
    state.ringtones = {
      items: rtData.items || [],
      dir: rtData.dir || "",
      ffmpeg: Boolean(rtData.ffmpeg),
    };
  } catch {
    /* 保留已有缓存 */
  }

  const wrap = el("div", {});

  // 1. 选择喜欢的歌曲开始截取
  const favoritesFirst = [
    ...state.library.filter((i) => i.is_favorite),
    ...state.library.filter((i) => !i.is_favorite),
  ];

  wrap.append(
    el("strong", { style: "display:block;font-size:13px;color:var(--text-secondary);margin-bottom:8px", text: "从喜欢的歌曲截取 iPhone 铃声 (.m4r · 最长 40 秒)" })
  );

  if (!favoritesFirst.length) {
    wrap.append(
      el(
        "div",
        { class: "rt-result-card" },
        el("strong", { text: "资料库暂无本地歌曲" }),
        el("p", { style: "margin:0;font-size:13px;color:var(--text-secondary)", text: "请先去「搜索」页下载喜欢的歌曲，下载后即可在此自由截取任意高潮片段转为 .m4r 铃声。" })
      )
    );
  } else {
    const pickList = el("div", { class: "action-sheet-list", style: "max-height:210px;overflow-y:auto;margin-bottom:16px" });
    for (const item of favoritesFirst.slice(0, 30)) {
      pickList.append(
        actionItem(
          item.is_favorite ? "heart-fill" : "scissors",
          item.title,
          `${item.artist_text} · ${fmtDuration(item.duration)}`,
          () => openRingtoneTrimmerModal(item),
          item.is_favorite ? "is-accent" : ""
        )
      );
    }
    wrap.append(pickList);
  }

  // 2. 已提取到电脑的铃声列表
  const rtItems = state.ringtones?.items || [];
  wrap.append(
    el(
      "div",
      { style: "display:flex;align-items:center;justify-content:space-between;margin:12px 0 8px" },
      el("strong", { style: "font-size:13px;color:var(--text-secondary)", text: `已提取到电脑的铃声 (${rtItems.length})` }),
      el("button", {
        type: "button",
        class: "text-link",
        style: "font-size:13px",
        text: "打开电脑铃声目录",
        onClick: async () => {
          try {
            const res = await api("/api/ringtones/open-folder", { method: "POST" });
            toast("已打开铃声目录", res.path);
          } catch (err) {
            toast("提示", state.ringtones?.dir || err.message);
          }
        },
      })
    )
  );

  if (state.ringtones?.dir) {
    wrap.append(el("p", { class: "rt-path-code", style: "margin:0 0 8px", text: `保存路径：${state.ringtones.dir}` }));
  }

  if (!rtItems.length) {
    wrap.append(el("p", { style: "margin:6px 0;font-size:13px;color:var(--text-secondary)", text: "暂未生成铃声文件，点上方任意歌曲即可开始截取。" }));
  } else {
    const rtBox = el("div", { class: "track-list-card" });
    rtItems.forEach((rt) => rtBox.append(makeRingtoneRow(rt)));
    wrap.append(rtBox);
  }

  openModal(
    "iPhone 铃声工坊 (.m4r)",
    wrap,
    el("button", { class: "btn-apple-primary", type: "button", text: "完成", onClick: closeModal })
  );
}

async function openRingtoneTrimmerModal(item) {
  stopRingtonePreview();
  const mainAudio = $("#audio");
  if (mainAudio && !mainAudio.paused) {
    state.player.userPaused = true;
    mainAudio.pause();
  }

  let totalDur = Math.max(10, Number(item.duration) || 180);
  let startSec = Math.min(Math.max(0, Math.round(totalDur * 0.2)), Math.max(0, totalDur - 30));
  let clipDur = Math.min(30, Math.min(40, totalDur - startSec));
  let fadeEnabled = true;
  let peaks = Array.from({ length: 64 }, (_, i) => 0.25 + 0.65 * Math.abs(Math.sin(i * 0.35 + 1.2)));

  const wrap = el("div", {});

  // 歌曲抬头
  wrap.append(
    el(
      "div",
      { class: "rt-header-card" },
      el("div", { class: "rt-header-art" }, buildArtNode(trackCoverUrl(item), "library", "style-rose")),
      el(
        "div",
        { class: "rt-header-meta" },
        el("strong", { text: item.title }),
        el("span", { text: `${item.artist_text} · 原曲 ${(item.ext || "").toUpperCase()}` })
      )
    )
  );

  // 波形可视化与选区高亮
  const waveBox = el("div", { class: "rt-waveform-box", title: "轻点波形任意位置快速设定铃声起点" });
  const windowHl = el("div", { class: "rt-window-highlight" });
  const playhead = el("div", { class: "rt-playhead", hidden: true });
  const barsWrap = el("div", { class: "rt-waveform-bars" });
  waveBox.append(windowHl, barsWrap, playhead);
  wrap.append(waveBox);

  // 时间条
  const rangeLabel = el("span", { text: "" });
  const durPill = el("span", { class: "rt-duration-pill", text: "" });
  wrap.append(el("div", { class: "rt-time-strip" }, rangeLabel, durPill));

  // 开始时间 & 截取时长滑块
  const startLabelVal = el("span", {});
  const durLabelVal = el("span", {});
  const startSlider = el("input", { type: "range", min: "0", max: String(Math.max(1, totalDur - 1)), step: "0.5", value: String(startSec) });
  const durSlider = el("input", { type: "range", min: "1", max: String(Math.min(40, totalDur)), step: "0.5", value: String(clipDur) });

  wrap.append(
    el(
      "div",
      { class: "rt-sliders" },
      el("div", { class: "rt-slider-row" }, el("label", {}, el("span", { text: "开始时间（可点波形快选）" }), startLabelVal), startSlider),
      el("div", { class: "rt-slider-row" }, el("label", {}, el("span", { text: "铃声时长（Apple 上限 40 秒）" }), durLabelVal), durSlider)
    )
  );

  // 快捷时长预设
  const presetsWrap = el("div", { class: "rt-presets" });
  const presetDefs = [
    { label: "15 秒精简", sec: 15 },
    { label: "30 秒推荐", sec: 30 },
    { label: "40 秒最长", sec: 40 },
  ];
  const presetBtns = presetDefs.map((p) => {
    const btn = el("button", {
      type: "button",
      class: "rt-preset-btn",
      text: p.label,
      onClick: () => {
        clipDur = Math.min(p.sec, Math.max(1, totalDur - startSec));
        durSlider.value = String(clipDur);
        syncTrimmerUI();
      },
    });
    presetsWrap.append(btn);
    return { btn, sec: p.sec };
  });
  wrap.append(presetsWrap);

  // 片段实时试听按钮
  const previewBtn = el("button", {
    type: "button",
    class: "btn-apple-secondary",
    style: "flex:1",
    onClick: toggleSegmentPreview,
  }, icon("play"), el("span", { text: "试听截取片段" }));

  wrap.append(el("div", { class: "rt-preview-bar" }, previewBtn));

  // 淡入淡出开关
  const fadeToggle = el("input", { type: "checkbox", class: "ios-switch", checked: fadeEnabled });
  fadeToggle.addEventListener("change", () => { fadeEnabled = fadeToggle.checked; });
  wrap.append(
    el(
      "label",
      { class: "rt-fade-row" },
      el("span", { text: "平滑淡入 / 淡出（1.5s 淡入 + 2s 淡出）" }),
      fadeToggle
    )
  );

  // 自定义铃声名称
  const nameInput = el("input", {
    type: "text",
    class: "ios-input",
    value: `${item.artist_text} - ${item.title}`,
    placeholder: "自定义铃声文件名（自动追加 .m4r）",
  });
  wrap.append(el("div", { class: "modal-field" }, el("label", { text: "铃声文件名称" }), nameInput));

  // 生成结果展示区
  const resultArea = el("div", {});
  wrap.append(resultArea);

  function renderWaveform() {
    barsWrap.replaceChildren();
    const sRatio = totalDur > 0 ? startSec / totalDur : 0;
    const eRatio = totalDur > 0 ? Math.min(1, (startSec + clipDur) / totalDur) : 1;
    peaks.forEach((pk, idx) => {
      const pos = idx / peaks.length;
      const inWin = pos >= sRatio && pos <= eRatio;
      barsWrap.append(
        el("span", {
          class: `rt-bar${inWin ? " is-selected" : ""}`,
          style: `height:${Math.max(14, Math.round(pk * 100))}%`,
        })
      );
    });
    windowHl.style.left = `${(sRatio * 100).toFixed(2)}%`;
    windowHl.style.width = `${Math.max(2, (eRatio - sRatio) * 100).toFixed(2)}%`;
  }

  function syncTrimmerUI() {
    if (startSec + clipDur > totalDur) {
      startSec = Math.max(0, totalDur - clipDur);
      startSlider.value = String(startSec);
    }
    const endSec = Math.min(totalDur, startSec + clipDur);
    rangeLabel.textContent = `${fmtPreciseTime(startSec)}  →  ${fmtPreciseTime(endSec)}`;
    durPill.textContent = `已选 ${clipDur.toFixed(1)}s / 40s`;
    startLabelVal.textContent = fmtPreciseTime(startSec);
    durLabelVal.textContent = `${clipDur.toFixed(1)} 秒`;
    presetBtns.forEach(({ btn, sec }) => btn.classList.toggle("is-active", Math.abs(clipDur - sec) < 0.6));
    renderWaveform();
  }

  startSlider.addEventListener("input", () => {
    startSec = Number(startSlider.value);
    syncTrimmerUI();
  });
  durSlider.addEventListener("input", () => {
    clipDur = Number(durSlider.value);
    syncTrimmerUI();
  });

  waveBox.addEventListener("click", (e) => {
    const rect = waveBox.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    startSec = Math.max(0, Math.min(totalDur - clipDur, ratio * totalDur));
    startSlider.value = String(startSec.toFixed(1));
    syncTrimmerUI();
    if (activeRingtonePreviewAudio) {
      activeRingtonePreviewAudio.currentTime = startSec;
    }
  });

  function toggleSegmentPreview() {
    if (activeRingtonePreviewAudio) {
      stopRingtonePreview();
      playhead.hidden = true;
      previewBtn.replaceChildren(icon("play"), el("span", { text: "试听截取片段" }));
      return;
    }
    const a = new Audio(`/api/library/${item.id}/stream`);
    activeRingtonePreviewAudio = a;
    previewBtn.replaceChildren(icon("pause"), el("span", { text: "停止片段试听" }));
    playhead.hidden = false;

    a.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(a.duration) && a.duration > 0) {
        totalDur = a.duration;
        startSlider.max = String(Math.max(1, totalDur - 1));
        durSlider.max = String(Math.min(40, totalDur));
        syncTrimmerUI();
      }
      a.currentTime = startSec;
      a.play().catch(() => {});
    }, { once: true });

    activeRingtonePreviewTimer = setInterval(() => {
      if (!activeRingtonePreviewAudio) return;
      const cur = activeRingtonePreviewAudio.currentTime || 0;
      const endSec = Math.min(totalDur, startSec + clipDur);
      playhead.style.left = `${Math.min(100, (cur / Math.max(1, totalDur)) * 100).toFixed(2)}%`;
      if (cur >= endSec) {
        activeRingtonePreviewAudio.currentTime = startSec;
      }
    }, 80);
  }

  const generateBtn = el("button", {
    type: "button",
    class: "btn-apple-primary",
    text: "生成 .m4r 并提取到电脑",
    onClick: async () => {
      stopRingtonePreview();
      playhead.hidden = true;
      previewBtn.replaceChildren(icon("play"), el("span", { text: "试听截取片段" }));
      generateBtn.disabled = true;
      generateBtn.textContent = "正在编码 .m4r…";
      try {
        const res = await api("/api/ringtones", {
          method: "POST",
          body: JSON.stringify({
            item_id: item.id,
            start: Number(startSec.toFixed(2)),
            duration: Number(clipDur.toFixed(2)),
            fade_in: fadeEnabled ? 1.5 : 0,
            fade_out: fadeEnabled ? 2.0 : 0,
            name: nameInput.value.trim(),
          }),
        });
        const rt = res.ringtone;
        toast("iPhone 铃声已生成", `${rt.filename} (${rt.duration}s)`, "success");
        resultArea.replaceChildren(
          el(
            "div",
            { class: "rt-result-card" },
            el("strong", { text: `✓ 已提取至电脑：${rt.filename}` }),
            el("span", { class: "rt-path-code", text: rt.path }),
            el("audio", { controls: true, src: rt.stream_url }),
            el(
              "div",
              { class: "action-sheet-list" },
              actionItem("download", "立即下载 .m4r 到当前设备", "保存至电脑下载目录或 iPhone「文件」App", () => {
                triggerFileDownload(rt.download_url);
              }, "is-accent"),
              actionItem("folder", "在电脑打开铃声目录 (Ringtones)", "访达 / 资源管理器中直接拖入 iPhone", async () => {
                try {
                  await api(`/api/ringtones/${encodeURIComponent(rt.filename)}/reveal`, { method: "POST" });
                } catch {
                  toast("保存位置", rt.path);
                }
              })
            ),
            el("p", {
              style: "margin:4px 0 0;font-size:12px;color:var(--text-secondary)",
              text: "iPhone 17 设为铃声：① 电脑直拖：连数据线把 .m4r 拖到 Mac 访达 / Windows Apple 设备里的 iPhone 图标；② 无线方式：下载到 iPhone「文件」→ 用「库乐队」打开 → 共享为电话铃声。",
            })
          )
        );
        await refreshAllData();
      } catch (err) {
        toast("生成铃声失败", err.message, "error");
      } finally {
        generateBtn.disabled = false;
        generateBtn.textContent = "生成 .m4r 并提取到电脑";
      }
    },
  });

  syncTrimmerUI();
  openModal(
    "制作 iPhone 铃声 (.m4r)",
    wrap,
    el("button", { class: "btn-apple-secondary", type: "button", text: "返回", onClick: () => { stopRingtonePreview(); openRingtoneStudioModal(); } }),
    generateBtn
  );

  // 异步拉取真实音频波形包络
  try {
    const wf = await api(`/api/library/${item.id}/waveform?bars=72`);
    if (wf.duration && wf.duration > 1) {
      totalDur = wf.duration;
      startSlider.max = String(Math.max(1, totalDur - 1));
      durSlider.max = String(Math.min(40, totalDur));
      if (startSec + clipDur > totalDur) {
        startSec = Math.max(0, totalDur - clipDur);
        startSlider.value = String(startSec);
      }
    }
    if (Array.isArray(wf.peaks) && wf.peaks.length >= 16) {
      peaks = wf.peaks;
    }
    syncTrimmerUI();
  } catch {
    /* 波形失败不影响截取 */
  }
}

/* ---------- 通用 Modal ---------- */

function openModal(title, bodyNode, ...footNodes) {
  stopRingtonePreview();
  $("#modalTitle").textContent = title;
  const body = $("#modalBody");
  body.replaceChildren();
  if (bodyNode) body.append(bodyNode);
  const foot = $("#modalFoot");
  foot.replaceChildren();
  for (const n of footNodes) {
    if (n) foot.append(n);
  }
  $("#modalLayer").hidden = false;
}

function closeModal() {
  stopRingtonePreview();
  $("#modalLayer").hidden = true;
}

/* ---------- 启动 ---------- */
document.addEventListener("DOMContentLoaded", init);
