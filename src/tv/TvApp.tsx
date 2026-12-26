import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  init,
  setFocus,
  pause as pauseSpatial,
  resume as resumeSpatial,
  getCurrentFocusKey,
  setKeyMap,
  useFocusable,
} from "@noriginmedia/norigin-spatial-navigation";
import { addPluginListener, invoke } from "@tauri-apps/api/core";
import {
  pluginCommand,
  pluginError,
  releaseMedia,
  type InstalledPlugin,
  type PreparedMedia,
} from "../plugins/client";
import type {
  Category,
  Episode,
  MediaDetail,
  MediaItem,
  Page,
  Playlist,
  Section,
} from "../plugins/protocol";
import {
  IHomeF,
  IGridF,
  ISearch,
  IVol,
  IRefresh,
  IPlayF,
  IBack,
  IChevR,
  IUser,
  ICheck,
  ISettings,
} from "../icons";
import {
  FocusButton,
  FocusRow,
  PosterCard,
  SourcePills,
  formatTime,
  imageUrl,
  requestId,
} from "./TvUi";
import TvPlayer from "./TvPlayer";
import "./tv.css";

// Explicit key map for Android WebView: real D-pad events carry Android
// keyCodes (19-22, 23/66), while desktop/Chrome tests use Arrow*/Enter.
function ensureNorigin() {
  const g = window as unknown as { __hgTvInit?: boolean };
  if (g.__hgTvInit) return;
  g.__hgTvInit = true;
  init({ distanceCalculationMethod: "center", throttle: 70, throttleKeypresses: true });
  setKeyMap({
    left: [37, 21, "ArrowLeft"],
    up: [38, 19, "ArrowUp"],
    right: [39, 22, "ArrowRight"],
    down: [40, 20, "ArrowDown"],
    enter: [13, 23, 66, "Enter"],
  });
}
ensureNorigin();

const POISONHS_MANIFEST =
  "https://gcore.jsdelivr.net/gh/poisonhs/HGhub-Plugin@main/manifest/manifest.json";
const POISONHS_STANDARD_IDS = new Set([
  "juzong.source",
  "jisu.source",
  "dhvideo.source",
  "auete.source",
  "netflixgc.source",
  "dbku.source",
  "yingxi.source",
  "hhkan.source",
  "pianku.source",
  "dpw.source",
  "duanju55.source",
  "mfdmgw.source",
  "vivy.source",
]);

type Tab = "home" | "category" | "search" | "plugins";
interface DetailRef { pluginId: string; mediaId: string }
interface PlayerState {
  key: string;
  pluginId: string;
  mediaId: string;
  episodeId: string;
  playlistId: string;
  title: string;
  episodeLabel: string;
}

const homeCache = new Map<string, Section[]>();
const categoryCache = new Map<string, Category[]>();
const searchMemory: { sourceId: string; query: string; items: MediaItem[]; next?: string | null } = {
  sourceId: "",
  query: "",
  items: [],
};

async function pluginCall<T>(id: string, method: string, args: Record<string, unknown> = {}): Promise<T> {
  return pluginCommand<T>("call", { id, method, args, requestId: requestId("call") });
}

function normalizeCategories(value: unknown): Category[] {
  if (Array.isArray(value)) return value as Category[];
  const items = (value as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as Category[]) : [];
}

function normalizePage<T>(value: unknown): Page<T> {
  if (value && typeof value === "object") {
    const p = value as { items?: T[]; next?: string | null };
    return { items: Array.isArray(p.items) ? p.items : [], next: p.next };
  }
  return { items: [] };
}

function preferredSourceId(list: InstalledPlugin[]): string {
  if (!list.length) return "";
  return (list.find((p) => p.meta.id === "jisu.source") || list.find((p) => p.meta.id === "juzong.source") || list[0]).meta.id;
}

function episodeLabel(ep: Episode, index: number): string {
  return (ep.label || ep.title || (ep.episodeNumber ? `第${ep.episodeNumber}集` : `第${index + 1}集`)).trim();
}

function statusText(status: string): string {
  const map: Record<string, string> = { ready: "已就绪", unloaded: "待加载", failed: "运行失败", incompatible: "不兼容", disabled: "已停用" };
  return map[status] || status;
}

function focusSoon(key: string, ms = 90): void {
  window.setTimeout(() => { void setFocus(key).catch(() => {}); }, ms);
}

export default function TvApp() {
  const [sources, setSources] = useState<InstalledPlugin[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState("");
  const [tab, setTab] = useState<Tab>("home");
  const [detailRef, setDetailRef] = useState<DetailRef | null>(null);
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [prepared, setPrepared] = useState<PreparedMedia | null>(null);
  const [prepareBusy, setPrepareBusy] = useState(false);
  const [prepareError, setPrepareError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [homeSourceId, setHomeSourceId] = useState("");
  const [categorySourceId, setCategorySourceId] = useState("");
  const [searchSourceId, setSearchSourceId] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importMsg, setImportMsg] = useState("");
  const [now, setNow] = useState(() => new Date());
  const [booted, setBooted] = useState(false);
  const lastSourceCount = useRef(0);
  const returnFocus = useRef<string | null>(null);
  const backRef = useRef<() => void>(() => {});
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;

  const reloadSources = useCallback(async () => {
    setSourcesLoading(true);
    setSourcesError("");
    try {
      const raw = await pluginCommand<InstalledPlugin[]>("list");
      const usable = (Array.isArray(raw) ? raw : []).filter(
        (p) => p && p.meta && p.enabled && p.meta.kind !== "resolver" && !p.meta.mature && ["ready", "unloaded"].includes(p.status),
      );
      setSources(usable);
    } catch (error) {
      setSourcesError(pluginError(error));
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  useEffect(() => { void reloadSources(); }, [reloadSources]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const homeSources = useMemo(() => sources.filter((p) => p.methods.includes("home.getSections")), [sources]);
  const categorySources = useMemo(() => sources.filter((p) => p.methods.includes("catalog.getCategories") || p.methods.includes("catalog.list")), [sources]);
  const searchSources = useMemo(() => sources.filter((p) => p.methods.includes("search.search")), [sources]);

  useEffect(() => {
    if (homeSources.length && !homeSources.some((p) => p.meta.id === homeSourceId)) setHomeSourceId(preferredSourceId(homeSources));
  }, [homeSources, homeSourceId]);
  useEffect(() => {
    if (categorySources.length && !categorySources.some((p) => p.meta.id === categorySourceId)) setCategorySourceId(preferredSourceId(categorySources));
  }, [categorySources, categorySourceId]);
  useEffect(() => {
    if (searchSources.length && !searchSources.some((p) => p.meta.id === searchSourceId)) {
      const id = preferredSourceId(searchSources);
      setSearchSourceId(id);
      if (searchMemory.sourceId !== id) { searchMemory.sourceId = id; searchMemory.query = ""; searchMemory.items = []; searchMemory.next = null; }
    }
  }, [searchSources, searchSourceId]);

  useEffect(() => {
    if (booted || sourcesLoading) return;
    setBooted(true);
    if (!sources.length) focusSoon("home-install", 160);
    else focusSoon("home-hero-cta", 160);
  }, [booted, sourcesLoading, sources.length]);

  useEffect(() => {
    // First-run onboarding: after importing plugins from the empty state, move
    // focus from the (now removed) import button into the fresh home hero.
    if (sources.length > 0 && lastSourceCount.current === 0) focusSoon("home-hero-cta", 420);
    lastSourceCount.current = sources.length;
  }, [sources.length]);

  const installPoisonhs = useCallback(async () => {
    if (importBusy) return;
    setImportBusy(true);
    setImportMsg("正在读取 HGhub-Plugin 列表…");
    try {
      const preview = await pluginCommand<{ token: string; name?: string; items: { key: string; id: string; name: string; error?: unknown }[] }>(
        "distribution.preview",
        { locations: [POISONHS_MANIFEST], requestId: requestId("preview") },
      );
      const chosen = (preview.items || []).filter((i) => !i.error && POISONHS_STANDARD_IDS.has(i.id));
      if (!chosen.length) throw new Error("清单里没有可导入的标准片源");
      setImportMsg(`正在导入 ${chosen.length} 个标准片源（跳过成人内容）…`);
      await pluginCommand("distribution.apply", {
        token: preview.token,
        selected: chosen.map((i) => i.key),
        allowDowngrade: false,
        installOnly: false,
        requestId: requestId("apply"),
      });
      setImportMsg(`已导入 ${chosen.length} 个片源，正在刷新…`);
      await reloadSources();
      setImportMsg(`导入完成：${chosen.length} 个标准片源已就绪`);
    } catch (error) {
      setImportMsg(`导入失败：${pluginError(error)}`);
    } finally {
      setImportBusy(false);
    }
  }, [importBusy, reloadSources]);

  const openMedia = useCallback((pluginId: string, mediaId: string) => {
    const current = getCurrentFocusKey();
    if (current && current !== "SN:ROOT") returnFocus.current = current;
    setDetailRef({ pluginId, mediaId });
  }, []);

  const startPlayback = useCallback((d: DetailRef, mediaTitle: string, playlist: Playlist, ep: Episode, index: number) => {
    setPrepared(null);
    setPrepareError("");
    setAttempt(0);
    setPlayer({
      key: `${d.pluginId}:${d.mediaId}:${playlist.id}:${ep.id}:${Date.now()}`,
      pluginId: d.pluginId,
      mediaId: d.mediaId,
      episodeId: ep.id,
      playlistId: playlist.id,
      title: mediaTitle,
      episodeLabel: episodeLabel(ep, index),
    });
  }, []);

  useEffect(() => {
    if (!player) return;
    pauseSpatial();
    return () => { resumeSpatial(); };
  }, [player !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!player) { setPrepared(null); setPrepareError(""); setPrepareBusy(false); return; }
    let alive = true;
    setPrepared(null);
    setPrepareError("");
    setPrepareBusy(true);
    pluginCommand<PreparedMedia>("media.prepare", {
      id: player.pluginId,
      args: { mediaId: player.mediaId, episodeId: player.episodeId, playlistId: player.playlistId, reason: "play" },
      requestId: requestId("play"),
    }).then((result) => {
      if (!alive) { releaseMedia(result.sessionId); return; }
      setPrepared(result);
      setPrepareBusy(false);
    }).catch((error) => {
      if (!alive) return;
      setPrepareError(pluginError(error));
      setPrepareBusy(false);
    });
    return () => { alive = false; };
  }, [player?.key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const closePlayer = useCallback(() => {
    setPlayer(null);
    setPrepared(null);
    setPrepareError("");
    setPrepareBusy(false);
  }, []);

  useEffect(() => {
    if (!player || prepared || prepareBusy) return;
    const onKey = (event: KeyboardEvent) => {
      const code = event.keyCode;
      if (event.key === "Enter" || code === 13 || code === 23 || code === 66) {
        event.preventDefault();
        setAttempt((n) => n + 1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [player, prepared, prepareBusy]);

  const goBack = useCallback(() => {
    if (player) { closePlayer(); return; }
    if (detailRef) {
      setDetailRef(null);
      const target = returnFocus.current || `rail-${tab}`;
      returnFocus.current = null;
      focusSoon(target, 100);
      return;
    }
    if (tab !== "home") {
      setTab("home");
      focusSoon("rail-home", 70);
      return;
    }
    void invoke("plugin:app|exit", { code: 0 }).catch(() => {});
  }, [player, closePlayer, detailRef, tab]);
  backRef.current = goBack;

  useEffect(() => {
    let listener: { unregister: () => Promise<void> } | undefined;
    let disposed = false;
    void addPluginListener("app", "back-button", () => backRef.current()).then((l) => {
      if (disposed) void l.unregister(); else listener = l;
    }).catch(() => {});
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "BrowserBack" || event.key === "GoBack" || event.keyCode === 4) {
        event.preventDefault();
        backRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      disposed = true;
      window.removeEventListener("keydown", onKey, true);
      if (listener) void listener.unregister();
    };
  }, []);

  const selectTab = useCallback((next: Tab) => {
    setDetailRef(null);
    setPlayer(null);
    setTab(next);
    if (next === "search") focusSoon("search-input", 160);
    else focusSoon(`rail-${next}`, 30);
  }, []);

  const activeSource = detailRef ? sources.find((p) => p.meta.id === detailRef.pluginId) : undefined;
  const railItems: { k: Tab; label: string; Icon: typeof IHomeF }[] = [
    { k: "home", label: "首页", Icon: IHomeF },
    { k: "category", label: "分类", Icon: IGridF },
    { k: "search", label: "搜索", Icon: ISearch },
    { k: "plugins", label: "片源", Icon: ISettings },
  ];
  const clock = `${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}`;

  return (
    <div className="tvtv-root">
      <div className="tv-ambient tv-ambient-one" />
      <div className="tv-ambient tv-ambient-two" />
      <aside className="tv-rail">
        <div className="tv-brand">
          <div className="tv-brand-mark">HG</div>
          <div className="tv-brand-text">hub<span>TV</span></div>
        </div>
        <nav className="tv-rail-nav" aria-label="主导航">
          {railItems.map(({ k, label, Icon }) => (
            <FocusButton
              key={k}
              focusKey={`rail-${k}`}
              className={`tv-rail-item${tab === k && !detailRef ? " tv-rail-active" : ""}`}
              ariaLabel={label}
              onEnter={() => selectTab(k)}
              onArrow={(direction) => direction !== "left"}
            >
              <Icon size={26} />
              <span>{label}</span>
            </FocusButton>
          ))}
        </nav>
        <div className="tv-rail-footer">
          <div className="tv-rail-time">{clock}</div>
          <div className="tv-rail-note">遥控器：方向键移动 · OK 进入</div>
        </div>
      </aside>

      <main className="tv-main">
        {sourcesError && sources.length === 0 && (
          <div className="tv-fatal">
            <h1>片源列表读取失败</h1>
            <p>{sourcesError}</p>
            <FocusButton focusKey="tv-sources-retry" className="tv-btn tv-btn-primary" onEnter={() => void reloadSources()}>
              重试读取
            </FocusButton>
          </div>
        )}
        {sourcesLoading && sources.length === 0 && !sourcesError && (
          <div className="tv-boot"><div className="tv-spinner" /><span>正在加载片源…</span></div>
        )}
        {!sourcesLoading && !sourcesError && sources.length === 0 && (
          <div className="tv-empty">
            <div className="tv-empty-kicker">HGhub TV</div>
            <h1>还没有安装片源</h1>
            <p>一键导入 poisonhs/HGhub-Plugin 的 13 个标准片源（自动跳过成人条目）。</p>
            <FocusButton focusKey="home-install" className="tv-btn tv-btn-primary" onEnter={() => void installPoisonhs()}>
              {importBusy ? "正在导入…" : "一键导入 poisonhs 标准源"}
            </FocusButton>
            {importMsg && <div className="tv-import-msg">{importMsg}</div>}
          </div>
        )}
        {sources.length > 0 && tab === "home" && !detailRef && activeSource === undefined && (
          <HomeScreen
            sources={homeSources}
            sourceId={homeSourceId}
            onSourceChange={setHomeSourceId}
            onOpen={openMedia}
          />
        )}
        {sources.length > 0 && tab === "category" && !detailRef && (
          <CategoryScreen
            sources={categorySources}
            sourceId={categorySourceId}
            onSourceChange={setCategorySourceId}
            onOpen={openMedia}
          />
        )}
        {sources.length > 0 && tab === "search" && !detailRef && (
          <SearchScreen
            sources={searchSources}
            sourceId={searchSourceId}
            onSourceChange={(id) => {
              window.clearTimeout((searchMemory as unknown as { _t?: number })._t);
              setSearchSourceId(id);
              if (searchMemory.sourceId !== id) { searchMemory.sourceId = id; searchMemory.query = ""; searchMemory.items = []; searchMemory.next = null; }
            }}
            onOpen={openMedia}
          />
        )}
        {sources.length > 0 && tab === "plugins" && !detailRef && (
          <PluginsScreen
            sources={sources}
            importBusy={importBusy}
            importMsg={importMsg}
            onInstall={() => void installPoisonhs()}
            onReload={() => void reloadSources()}
          />
        )}
        {detailRef && activeSource && (
          <DetailScreen
            key={`${detailRef.pluginId}:${detailRef.mediaId}`}
            plugin={activeSource}
            mediaId={detailRef.mediaId}
            leftRailKey={`rail-${tab}`}
            onPlay={(title, playlist, ep, index) => startPlayback(detailRef, title, playlist, ep, index)}
            onRetry={() => setDetailRef({ ...detailRef })}
            onOpen={(pluginId, mediaId) => setDetailRef({ pluginId, mediaId })}
          />
        )}
        {player && prepared && (
          <TvPlayer
            key={player.key}
            media={prepared}
            title={player.title}
            episodeLabel={player.episodeLabel}
            onExit={closePlayer}
            onEnded={closePlayer}
          />
        )}
        {player && !prepared && (
          <div className="tv-player tv-player-prep">
            <div className="tv-player-prep-inner">
              {prepareError ? (
                <>
                  <div className="tv-player-error-title">无法开始播放</div>
                  <div className="tv-player-error-msg">{prepareError}</div>
                  <div className="tv-player-error-tip">按 OK 重试　·　按返回键回到选集</div>
                </>
              ) : (
                <>
                  <div className="tv-spinner" />
                  <div className="tv-player-prep-title">{player.title}</div>
                  <div className="tv-player-prep-text">{player.episodeLabel} · 正在解析播放地址…</div>
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

/* ───────────────────────── Home ───────────────────────── */

function HomeScreen({
  sources,
  sourceId,
  onSourceChange,
  onOpen,
}: {
  sources: InstalledPlugin[];
  sourceId: string;
  onSourceChange: (id: string) => void;
  onOpen: (pluginId: string, mediaId: string) => void;
}) {
  const [sections, setSections] = useState<Section[]>(() => (sourceId ? homeCache.get(sourceId) || [] : []));
  const [loading, setLoading] = useState(!homeCache.has(sourceId));
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const source = sources.find((p) => p.meta.id === sourceId);
  const sourceName = source?.meta.name || "";

  useEffect(() => {
    if (!sourceId) return;
    const cached = reload === 0 ? homeCache.get(sourceId) : undefined;
    if (cached && cached.length) {
      setSections(cached); setLoading(false); setError("");
      return;
    }
    let alive = true;
    setLoading(true); setError("");
    pluginCall<Page<Section>>(sourceId, "home.getSections", { limit: 20 }).then((res) => {
      const page = normalizePage<Section>(res);
      const result = page.items.filter((s) => s && Array.isArray(s.items) && s.items.length > 0);
      homeCache.set(sourceId, result);
      if (alive) { setSections(result); setLoading(false); }
    }).catch((e) => { if (alive) { setError(pluginError(e)); setLoading(false); } });
    return () => { alive = false; };
  }, [sourceId, reload]);

  if (!sources.length) {
    return (
      <div className="tv-screen">
        <div className="tv-note-panel"><h2>这个片源没有推荐首页</h2><p>请到「分类」或「搜索」页浏览，或在片源页切换片源。</p></div>
      </div>
    );
  }
  const hero = sections.find((s) => s.items?.length)?.items[0];
  const heroImage = imageUrl(hero?.backdrop) || imageUrl(hero?.cover);

  return (
    <div className="tv-screen tv-home">
      <div className="tv-home-top">
        <div>
          <div className="tv-eyebrow">10-FOOT CINEMA · {sourceName || "正在加载"}</div>
          <h1 className="tv-page-title">今晚看什么</h1>
        </div>
        <div className="tv-home-clock">{new Date().getHours() < 6 ? "夜深了，挑一部好片" : "片源已就绪，慢慢挑"}</div>
      </div>
      <SourcePills prefix="home" sources={sources.map((p) => ({ id: p.meta.id, name: p.meta.name }))} selectedId={sourceId} onSelect={onSourceChange} label="首页片源" leftRailKey="rail-home" />

      {loading && !sections.length && (
        <div className="tv-home-loading">
          <div className="tv-hero-skeleton" />
          <div className="tv-spinner-row"><div className="tv-spinner" /><span>正在获取推荐内容…</span></div>
        </div>
      )}
      {error && (
        <div className="tv-note-panel">
          <h2>读取首页失败</h2>
          <p>{error}</p>
          <FocusButton focusKey="home-retry" className="tv-btn" onEnter={() => { homeCache.delete(sourceId); setReload((n) => n + 1); }}>重试</FocusButton>
        </div>
      )}
      {!loading && !error && !sections.length && (
        <div className="tv-note-panel"><h2>这个片源暂时没有首页内容</h2><p>可以切换到其他片源，或到「分类」里看看。</p></div>
      )}
      {sections.length > 0 && hero && (
        <>
          <div className="tv-hero">
            {heroImage ? <img className="tv-hero-art" src={heroImage} alt="" /> : <div className="tv-hero-art tv-hero-fallback" />}
            <div className="tv-hero-overlay" />
            <div className="tv-hero-content">
              <div className="tv-hero-kicker"><span>{sourceName}</span>{hero.type && <em>{hero.type === "anime" ? "动漫" : hero.type === "series" ? "剧集" : hero.type === "movie" ? "电影" : hero.type === "variety" ? "综艺" : "精选"}</em>}</div>
              <h2 className="tv-hero-title">{hero.title}</h2>
              {hero.tags?.length ? <div className="tv-hero-tags">{hero.tags.slice(0, 4).map((t) => <span key={t}>{t}</span>)}</div> : null}
              {hero.description ? <p className="tv-hero-desc">{hero.description}</p> : null}
              <div className="tv-hero-actions">
                <FocusButton focusKey="home-hero-cta" className="tv-btn tv-btn-primary" ariaLabel={`查看详情：${hero.title}`} onEnter={() => onOpen(sourceId, hero.id)} onArrow={(dir) => { if (dir === "left") { focusSoon("rail-home", 0); return false; } return true; }}>
                  <IPlayF size={20} /><span>查看详情</span>
                </FocusButton>
                <span className="tv-hero-hint">按 ↓ 浏览更多推荐</span>
              </div>
            </div>
          </div>
          {sections.map((section, si) => (
            <section className="tv-section" key={`${sourceId}-${section.id}-${si}`}>
              <div className="tv-section-head">
                <h2>{section.title || (si === 0 ? "精选推荐" : `推荐 ${si + 1}`)}</h2>
                <span>{section.items.length} 部</span>
              </div>
              <FocusRow rowKey={`home-row-${sourceId}-${si}`} className="tv-row">
                {section.items.slice(0, 30).map((item, ii) => (
                  <PosterCard key={`${item.id}-${ii}`} focusKey={`home-card-${sourceId}-${si}-${ii}`} item={item} onEnter={() => onOpen(sourceId, item.id)} onLeft={ii === 0 ? () => focusSoon("rail-home", 0) : undefined} />
                ))}
              </FocusRow>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

/* ───────────────────────── Category ───────────────────────── */

function CategoryScreen({
  sources,
  sourceId,
  onSourceChange,
  onOpen,
}: {
  sources: InstalledPlugin[];
  sourceId: string;
  onSourceChange: (id: string) => void;
  onOpen: (pluginId: string, mediaId: string) => void;
}) {
  const [cats, setCats] = useState<Category[]>(() => (sourceId ? categoryCache.get(sourceId) || [] : []));
  const [catsLoading, setCatsLoading] = useState(!categoryCache.has(sourceId));
  const [catsError, setCatsError] = useState("");
  const [selectedId, setSelectedId] = useState(() => {
    const cached = sourceId ? categoryCache.get(sourceId) : undefined;
    return cached?.[0]?.children?.[0]?.id || cached?.[0]?.id || "";
  });
  const [items, setItems] = useState<MediaItem[]>([]);
  const [next, setNext] = useState<string | null | undefined>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [moreLoading, setMoreLoading] = useState(false);
  const [refreshCats, setRefreshCats] = useState(0);
  const pendingSelect = useRef<number | undefined>(undefined);

  const flatCats = useMemo(() => {
    const out: Category[] = [];
    cats.forEach((c) => { out.push(c); (c.children || []).forEach((ch) => out.push(ch)); });
    return out;
  }, [cats]);
  const selectedCategory = flatCats.find((c) => c.id === selectedId);

  useEffect(() => {
    if (!sourceId) return;
    const cached = refreshCats === 0 ? categoryCache.get(sourceId) : undefined;
    if (cached && cached.length) {
      setCats(cached); setCatsLoading(false); setCatsError("");
      return;
    }
    let alive = true;
    setCatsLoading(true); setCatsError(""); setCats([]);
    pluginCall<unknown>(sourceId, "catalog.getCategories", {}).then((res) => {
      const list = normalizeCategories(res);
      categoryCache.set(sourceId, list);
      if (!alive) return;
      setCats(list); setCatsLoading(false);
      const first = list[0]?.children?.[0]?.id || list[0]?.id || "";
      setSelectedId(first);
    }).catch((e) => { if (alive) { setCatsError(pluginError(e)); setCatsLoading(false); } });
    return () => { alive = false; window.clearTimeout(pendingSelect.current); };
  }, [sourceId, refreshCats]);

  useEffect(() => {
    if (!sourceId || !selectedId) { setItems([]); return; }
    let alive = true;
    setListLoading(true); setListError(""); setItems([]); setNext(null);
    pluginCall<Page<MediaItem>>(sourceId, "catalog.list", { categoryId: selectedId, limit: 30 }).then((res) => {
      const page = normalizePage<MediaItem>(res);
      if (!alive) return;
      setItems(page.items); setNext(page.next); setListLoading(false);
    }).catch((e) => { if (alive) { setListError(pluginError(e)); setListLoading(false); } });
    return () => { alive = false; };
  }, [sourceId, selectedId]);

  const loadMore = async () => {
    if (!next || moreLoading) return;
    setMoreLoading(true); setListError("");
    try {
      const page = normalizePage<MediaItem>(await pluginCall<Page<MediaItem>>(sourceId, "catalog.list", { categoryId: selectedId, cursor: next, limit: 30 }));
      setItems((old) => [...old, ...page.items]); setNext(page.next);
    } catch (e) { setListError(pluginError(e)); }
    finally { setMoreLoading(false); }
  };

  const previewSelect = (id: string) => {
    if (id === selectedId) return;
    window.clearTimeout(pendingSelect.current);
    pendingSelect.current = window.setTimeout(() => { if (pendingSelect.current !== undefined) setSelectedId(id); }, 260);
  };
  const selectNow = (id: string) => { window.clearTimeout(pendingSelect.current); setSelectedId(id); };

  if (!sources.length) {
    return <div className="tv-screen"><div className="tv-note-panel"><h2>没有带分类的片源</h2><p>请先到片源页导入或启用其他片源。</p></div></div>;
  }

  return (
    <div className="tv-screen tv-category-screen">
      <div className="tv-home-top">
        <div>
          <div className="tv-eyebrow">BROWSE BY MOOD</div>
          <h1 className="tv-page-title">分类</h1>
        </div>
        <div className="tv-home-clock">左右滑动片源 · 上下切换分类 · 焦点停留即加载</div>
      </div>
      <SourcePills prefix="cat" sources={sources.map((p) => ({ id: p.meta.id, name: p.meta.name }))} selectedId={sourceId} onSelect={onSourceChange} label="分类片源" leftRailKey="rail-category" />

      {catsLoading && (
        <div className="tv-cat-loading"><div className="tv-spinner" /><span>正在读取分类…</span></div>
      )}
      {catsError && (
        <div className="tv-note-panel"><h2>读取分类失败</h2><p>{catsError}</p>
          <FocusButton focusKey="cat-retry" className="tv-btn" onEnter={() => { categoryCache.delete(sourceId); setRefreshCats((n) => n + 1); }}>重试</FocusButton>
        </div>
      )}
      {!catsLoading && !catsError && cats.length > 0 && (
        <div className="tv-cat-layout">
          <div className="tv-cat-list-wrap">
            <div className="tv-cat-list-title">频道</div>
            <div className="tv-cat-list">
              {cats.map((c) => (
                <React.Fragment key={c.id}>
                  <FocusButton
                    focusKey={`cat-item-${c.id}`}
                    className={`tv-cat-item${selectedId === c.id ? " tv-cat-active" : ""}`}
                    ariaLabel={c.label}
                    onFocusChange={(f) => { if (f) previewSelect(c.id); }}
                    onEnter={() => selectNow(c.id)}
                    onArrow={(dir) => {
                      if (dir === "left") { focusSoon("rail-category", 0); return false; }
                      if (dir === "right") { focusSoon("cat-card-0", 20); return false; }
                      return true;
                    }}
                  >
                    <span>{c.label}</span><IChevR size={16} />
                  </FocusButton>
                  {(c.children || []).map((ch) => (
                    <FocusButton
                      key={ch.id}
                      focusKey={`cat-item-${ch.id}`}
                      className={`tv-cat-item tv-cat-child${selectedId === ch.id ? " tv-cat-active" : ""}`}
                      ariaLabel={ch.label}
                      onFocusChange={(f) => { if (f) previewSelect(ch.id); }}
                      onEnter={() => selectNow(ch.id)}
                      onArrow={(dir) => {
                        if (dir === "left") { focusSoon("rail-category", 0); return false; }
                        if (dir === "right") { focusSoon("cat-card-0", 20); return false; }
                        return true;
                      }}
                    >
                      <span>{ch.label}</span><IChevR size={16} />
                    </FocusButton>
                  ))}
                </React.Fragment>
              ))}
            </div>
          </div>
          <div className="tv-cat-content">
            <div className="tv-cat-content-head">
              <div>
                <h2>{selectedCategory?.label || "内容"}</h2>
                <span>{selectedCategory ? `${sourceId.replace(".source", "")} · ${items.length} 部已加载` : "请选择左侧频道"}</span>
              </div>
              {selectedCategory && <span className="tv-cat-refresh">焦点停留自动加载</span>}
            </div>
            {listLoading && <div className="tv-grid-loading"><div className="tv-spinner" /><span>正在加载 {selectedCategory?.label || "内容"}…</span></div>}
            {listError && !listLoading && (
              <div className="tv-note-panel"><h2>加载内容失败</h2><p>{listError}</p>
                <FocusButton focusKey="cat-list-retry" className="tv-btn" onEnter={() => setSelectedId((old) => old)}>重试</FocusButton>
              </div>
            )}
            {!listLoading && !listError && !items.length && (
              <div className="tv-note-panel"><h2>这个分类暂时没有内容</h2><p>换一个分类或片源试试。</p></div>
            )}
            {items.length > 0 && (
              <div className="tv-grid">
                {items.map((item, index) => (
                  <PosterCard key={`${item.id}-${index}`} variant="grid" focusKey={`cat-card-${index}`} item={item} onEnter={() => onOpen(sourceId, item.id)} onLeft={index % 5 === 0 ? () => focusSoon(`cat-item-${selectedId}`, 0) : undefined} />
                ))}
              </div>
            )}
            {next && !listLoading && (
              <div className="tv-load-more-wrap">
                <FocusButton focusKey={`cat-more-${items.length}`} className="tv-btn" onEnter={() => void loadMore()}>
                  {moreLoading ? "正在加载…" : "加载更多"}
                </FocusButton>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Search ───────────────────────── */

function SearchScreen({
  sources,
  sourceId,
  onSourceChange,
  onOpen,
}: {
  sources: InstalledPlugin[];
  sourceId: string;
  onSourceChange: (id: string) => void;
  onOpen: (pluginId: string, mediaId: string) => void;
}) {
  const [query, setQuery] = useState(() => (searchMemory.sourceId === sourceId ? searchMemory.query : ""));
  const [items, setItems] = useState<MediaItem[]>(() => (searchMemory.sourceId === sourceId ? searchMemory.items : []));
  const [next, setNext] = useState<string | null | undefined>(() => (searchMemory.sourceId === sourceId ? searchMemory.next : null));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [searched, setSearched] = useState(() => Boolean(searchMemory.query && searchMemory.items.length));
  const [moreLoading, setMoreLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeSource = sources.find((p) => p.meta.id === sourceId);

  const { ref: searchFocusRef, focused: searchFocused } = useFocusable({
    focusKey: "search-input",
    onFocus: () => { window.setTimeout(() => inputRef.current?.focus(), 30); },
    onEnterPress: () => { inputRef.current?.focus(); },
    onArrowPress: () => true,
  });

  useEffect(() => {
    // When the TV shell opens this screen we setFocus('search-input'); make sure
    // the DOM field really receives focus so the TV IME can open.
    if (getCurrentFocusKey() === "search-input") window.setTimeout(() => inputRef.current?.focus(), 120);
  }, []);
  useEffect(() => {
    // Source pill changed: restore this screen from its per-source memory.
    setQuery(searchMemory.sourceId === sourceId ? searchMemory.query : "");
    setItems(searchMemory.sourceId === sourceId ? searchMemory.items : []);
    setNext(searchMemory.sourceId === sourceId ? searchMemory.next : null);
    setSearched(Boolean(searchMemory.sourceId === sourceId && searchMemory.query && searchMemory.items.length));
    setError("");
  }, [sourceId]);

  const commitMemory = (q: string, newItems: MediaItem[], newNext?: string | null) => {
    searchMemory.sourceId = sourceId; searchMemory.query = q; searchMemory.items = newItems; searchMemory.next = newNext;
  };

  const runSearch = async (append = false) => {
    const q = query.trim();
    if (!q || !sourceId) return;
    if (append) { if (!next || moreLoading) return; setMoreLoading(true); }
    else { setLoading(true); setSearched(true); setItems([]); setNext(null); }
    setError("");
    try {
      const page = normalizePage<MediaItem>(await pluginCall<Page<MediaItem>>(sourceId, "search.search", { query: q, limit: 40, ...(append ? { cursor: next } : {}) }));
      if (append) {
        const merged = [...items, ...page.items];
        setItems(merged); setNext(page.next); commitMemory(q, merged, page.next);
      } else {
        setItems(page.items); setNext(page.next); commitMemory(q, page.items, page.next);
        window.clearTimeout((window as unknown as { __tvFocusTimer?: number }).__tvFocusTimer);
        (window as unknown as { __tvFocusTimer?: number }).__tvFocusTimer = window.setTimeout(() => { if (page.items.length) void setFocus("search-card-0").catch(() => {}); }, 120);
      }
    } catch (e) { setError(pluginError(e)); }
    finally { setLoading(false); setMoreLoading(false); }
  };

  const inputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    const key = event.key;
    if (key === "Enter") {
      event.preventDefault();
      if ((event.nativeEvent as unknown as { isComposing?: boolean }).isComposing) return;
      void runSearch(false);
    } else if (key === "ArrowDown") {
      event.preventDefault();
      inputRef.current?.blur();
      void setFocus("search-go").catch(() => {});
    } else if (key === "ArrowUp") {
      event.preventDefault();
      inputRef.current?.blur();
      focusSoon(`search-source-${sourceId}`, 20);
    } else if (key === "Escape" || event.keyCode === 4) {
      event.preventDefault();
      inputRef.current?.blur();
      focusSoon("rail-search", 30);
    }
  };

  return (
    <div className="tv-screen tv-search-screen">
      <div className="tv-home-top">
        <div>
          <div className="tv-eyebrow">FIND YOUR NEXT WATCH</div>
          <h1 className="tv-page-title">搜索</h1>
        </div>
        <div className="tv-home-clock">片名 / 演员 / 关键词</div>
      </div>
      {sources.length > 0 ? (
        <SourcePills prefix="search" sources={sources.map((p) => ({ id: p.meta.id, name: p.meta.name }))} selectedId={sourceId} onSelect={(id) => { if (id !== sourceId) { setQuery(""); setItems([]); setSearched(false); setError(""); } onSourceChange(id); }} label="搜索片源" leftRailKey="rail-search" />
      ) : (
        <div className="tv-note-panel"><h2>没有支持搜索的片源</h2><p>请切换其他片源或到片源页导入。</p></div>
      )}
      <div className="tv-search-bar">
        <div
          ref={searchFocusRef as React.Ref<HTMLDivElement>}
          tabIndex={-1}
          className={`tv-search-box${searchFocused ? " tv-focused" : ""}`}
          role="searchbox"
          aria-label="搜索关键词"
        >
          <ISearch size={24} />
          <input
            ref={inputRef}
            className="tv-search-input"
            type="search"
            enterKeyHint="search"
            placeholder="输入片名、演员或关键词…"
            value={query}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => { setQuery(e.target.value); searchMemory.query = e.target.value; }}
            onKeyDown={inputKeyDown}
          />
          <span className="tv-search-caret">按 OK 唤起键盘</span>
        </div>
        <FocusButton focusKey="search-go" className="tv-btn tv-btn-primary tv-search-go" onEnter={() => void runSearch(false)} ariaLabel="开始搜索">
          搜索
        </FocusButton>
      </div>
      <div className="tv-search-hint">在输入框按 ↓ 或按 OK 到「搜索」按钮 · 输入法键盘里确认即可搜索</div>
      {loading && <div className="tv-grid-loading"><div className="tv-spinner" /><span>正在搜索 {activeSource?.meta.name || ""}…</span></div>}
      {error && <div className="tv-note-panel"><h2>搜索失败</h2><p>{error}</p></div>}
      {!loading && !error && searched && !items.length && (
        <div className="tv-note-panel"><h2>没有找到相关内容</h2><p>换一个关键词，或切换到其他片源再试。</p></div>
      )}
      {!loading && !searched && !error && (
        <div className="tv-search-empty">
          <div className="tv-search-empty-mark">⌕</div>
          <div><strong>搜索这个片源</strong><span>支持片名、演员或任意关键词</span></div>
        </div>
      )}
      {items.length > 0 && (
        <>
          <div className="tv-section-head tv-search-result-head"><h2>结果</h2><span>{activeSource?.meta.name} · {items.length} 项</span></div>
          <div className="tv-grid">
            {items.map((item, index) => (
              <PosterCard key={`${item.id}-${index}`} variant="grid" focusKey={`search-card-${index}`} item={item} onEnter={() => onOpen(sourceId, item.id)} onLeft={index % 5 === 0 ? () => focusSoon("rail-search", 0) : undefined} />
            ))}
          </div>
          {next && (
            <div className="tv-load-more-wrap">
              <FocusButton focusKey={`search-more-${items.length}`} className="tv-btn" onEnter={() => void runSearch(true)}>
                {moreLoading ? "正在加载…" : "加载更多结果"}
              </FocusButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ───────────────────────── Detail ───────────────────────── */

function DetailScreen({
  plugin,
  mediaId,
  leftRailKey,
  onPlay,
  onRetry,
  onOpen,
}: {
  plugin: InstalledPlugin;
  mediaId: string;
  leftRailKey: string;
  onPlay: (title: string, playlist: Playlist, ep: Episode, index: number) => void;
  onRetry: () => void;
  onOpen: (pluginId: string, mediaId: string) => void;
}) {
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  const [playlistId, setPlaylistId] = useState("");
  const [selectedEpId, setSelectedEpId] = useState("");
  const pendingPlaylist = useRef<number | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(""); setDetail(null);
    pluginCall<MediaDetail>(plugin.meta.id, "media.getDetail", { id: mediaId }).then((d) => {
      if (!alive) return;
      if (!d || !d.title) throw new Error("作品详情为空");
      const lists = Array.isArray(d.playlists) ? d.playlists : [];
      const firstPlaylist = lists[0];
      setDetail(d);
      setPlaylistId(firstPlaylist?.id || "");
      setSelectedEpId(firstPlaylist?.episodes?.[0]?.id || "");
      setLoading(false);
      focusSoon(lists[0]?.episodes?.length ? "detail-play" : "detail-playlist-" + (firstPlaylist?.id || ""), 220);
    }).catch((e) => { if (alive) { setError(pluginError(e)); setLoading(false); } });
    return () => { alive = false; window.clearTimeout(pendingPlaylist.current); };
  }, [plugin.meta.id, mediaId, round]);

  const playlists = detail?.playlists || [];
  const activePlaylist = playlists.find((p) => p.id === playlistId) || playlists[0];
  const episodes = activePlaylist?.episodes || [];
  const selectedEp = episodes.find((e) => e.id === selectedEpId) || episodes[0];
  const selectedIndex = selectedEp ? episodes.findIndex((e) => e.id === selectedEp.id) : -1;
  const backdrop = imageUrl(detail?.backdrop) || imageUrl(detail?.cover);
  const cover = imageUrl(detail?.cover) || imageUrl(detail?.backdrop);

  const switchPlaylist = (id: string) => {
    if (!id || id === playlistId) return;
    const target = playlists.find((p) => p.id === id);
    if (!target) return;
    setPlaylistId(id);
    setSelectedEpId(target.episodes?.[0]?.id || "");
  };
  const previewPlaylist = (id: string) => {
    if (id === playlistId) return;
    window.clearTimeout(pendingPlaylist.current);
    pendingPlaylist.current = window.setTimeout(() => { if (pendingPlaylist.current !== undefined) switchPlaylist(id); }, 260);
  };

  if (loading) {
    return (
      <div className="tv-screen tv-detail-screen">
        <div className="tv-detail-loading">
          <div className="tv-spinner" /><span>正在读取作品详情…</span>
        </div>
      </div>
    );
  }
  if (error || !detail) {
    return (
      <div className="tv-screen tv-detail-screen">
        <div className="tv-note-panel tv-detail-error">
          <div className="tv-eyebrow">{plugin.meta.name} · DETAIL</div>
          <h2>读取详情失败</h2>
          <p>{error || "没有返回作品数据"}</p>
          <div className="tv-detail-error-actions">
            <FocusButton focusKey="detail-retry" className="tv-btn tv-btn-primary" onEnter={() => setRound((n) => n + 1)}>重试</FocusButton>
            <FocusButton focusKey="detail-retry-back" className="tv-btn" onEnter={onRetry}>返回上一页</FocusButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="tv-screen tv-detail-screen">
      {backdrop && <img className="tv-detail-backdrop" src={backdrop} alt="" />}
      <div className="tv-detail-scrim" />
      <div className="tv-detail-content">
        <div className="tv-detail-kicker-line">
          <span>{plugin.meta.name}</span>
          <span className="tv-detail-kicker-dot">·</span>
          <span>作品详情</span>
        </div>
        <div className="tv-detail-main">
          <div className="tv-detail-poster">
            {cover ? <img src={cover} alt="" /> : <div className="tv-detail-poster-fallback"><span>{detail.title.slice(0, 1)}</span><small>{plugin.meta.name}</small></div>}
          </div>
          <div className="tv-detail-copy">
            <h1>{detail.title}</h1>
            <div className="tv-detail-meta">
              {detail.year ? <span>{detail.year}</span> : null}
              {detail.score ? <span className="tv-detail-score">{detail.score.toFixed(1)} 分</span> : null}
              {detail.type ? <span>{detail.type === "anime" ? "动漫" : detail.type === "series" ? "剧集" : detail.type === "movie" ? "电影" : detail.type === "variety" ? "综艺" : detail.type === "short" ? "短剧" : "影视"}</span> : null}
              {detail.totalEpisodes || detail.episodeCount ? <span>共 {detail.totalEpisodes || detail.episodeCount} 集</span> : null}
            </div>
            {detail.tags?.length ? <div className="tv-detail-tags">{detail.tags.slice(0, 8).map((t) => <span key={t}>{t}</span>)}</div> : null}
            {detail.description ? <p className="tv-detail-desc">{detail.description}</p> : null}
            {detail.people?.length ? <div className="tv-detail-people">{detail.people.slice(0, 4).map((p) => <span key={p.name}>{p.name}{p.role ? <em>{p.role}</em> : null}</span>)}</div> : null}
            <div className="tv-detail-actions">
              <FocusButton
                focusKey="detail-play"
                className="tv-btn tv-btn-primary"
                disabled={!selectedEp}
                ariaLabel={`播放 ${detail.title} ${selectedEp ? episodeLabel(selectedEp, selectedIndex) : ""}`}
                onEnter={() => { if (selectedEp && activePlaylist) onPlay(detail.title, activePlaylist, selectedEp, selectedIndex); }}
                onArrow={(dir) => { if (dir === "left") { focusSoon(leftRailKey, 0); return false; } return true; }}
              >
                <IPlayF size={22} /><span>播放{selectedEp ? " · " + episodeLabel(selectedEp, selectedIndex) : ""}</span>
              </FocusButton>
              <span className="tv-detail-action-hint">OK 直接播放　·　↓ 选集</span>
            </div>
          </div>
        </div>

        {playlists.length > 1 && (
          <section className="tv-detail-section">
            <div className="tv-detail-section-head"><h2>播放列表</h2><span>{playlists.length} 条线路</span></div>
            <FocusRow rowKey="detail-playlists" className="tv-row tv-pills-row">
              {playlists.map((pl, i) => (
                <FocusButton
                  key={pl.id}
                  focusKey={`detail-playlist-${pl.id}-${i}`}
                  className={`tv-pill${pl.id === playlistId ? " tv-pill-active" : ""}`}
                  ariaLabel={`播放列表：${pl.label || pl.id}`}
                  onFocusChange={(focused) => { if (focused) previewPlaylist(pl.id); }}
                  onEnter={() => switchPlaylist(pl.id)}
                  onArrow={(dir) => { if (dir === "left" && i === 0) { focusSoon(leftRailKey, 0); return false; } return true; }}
                >
                  <span className="tv-pill-dot" /><span className="tv-pill-text">{pl.label || pl.id}</span>
                </FocusButton>
              ))}
            </FocusRow>
          </section>
        )}

        <section className="tv-detail-section">
          <div className="tv-detail-section-head"><h2>选集</h2><span>{episodes.length ? `共 ${episodes.length} 集 · ${activePlaylist?.label || "默认"}` : "暂无可播放剧集"}</span></div>
          {episodes.length > 0 ? (
            <FocusRow rowKey={`detail-episodes-${playlistId}-${episodes.length}`} className="tv-row tv-episodes-row">
              {episodes.map((ep, index) => (
                <FocusButton
                  key={`${ep.id}-${index}`}
                  focusKey={`detail-ep-${episodeKey(ep.id)}-${index}`}
                  className={`tv-episode${selectedEp?.id === ep.id ? " tv-episode-active" : ""}`}
                  ariaLabel={`${episodeLabel(ep, index)}${ep.title && ep.title !== ep.label ? "，" + ep.title : ""}`}
                  onFocusChange={(focused) => { if (focused) setSelectedEpId(ep.id); }}
                  onEnter={() => onPlay(detail.title, activePlaylist!, ep, index)}
                  onArrow={(dir) => { if (dir === "left" && index === 0) { focusSoon(leftRailKey, 0); return false; } return true; }}
                >
                  <span className="tv-episode-index">{String(index + 1).padStart(2, "0")}</span>
                  <span className="tv-episode-label">{episodeLabel(ep, index)}</span>
                  {ep.durationSec ? <span className="tv-episode-duration">{formatTime(ep.durationSec)}</span> : null}
                </FocusButton>
              ))}
            </FocusRow>
          ) : (
            <div className="tv-note-panel tv-note-inline"><p>这个片源没有返回可播放的剧集。可以按返回键回到上一页，换一个片源再试。</p></div>
          )}
        </section>

        {detail.related?.length ? (
          <section className="tv-detail-section">
            <div className="tv-detail-section-head"><h2>相关推荐</h2></div>
            <FocusRow rowKey={`detail-related-${playlistId}`} className="tv-row">
              {detail.related.slice(0, 18).map((item, i) => (
                <PosterCard key={`${item.id}-${i}`} focusKey={`detail-related-${i}`} item={item} onEnter={() => onOpen(plugin.meta.id, item.id)} onLeft={i === 0 ? () => focusSoon(leftRailKey, 0) : undefined} />
              ))}
            </FocusRow>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function episodeKey(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
}

/* ───────────────────────── Plugins ───────────────────────── */

function PluginsScreen({
  sources,
  importBusy,
  importMsg,
  onInstall,
  onReload,
}: {
  sources: InstalledPlugin[];
  importBusy: boolean;
  importMsg: string;
  onInstall: () => void;
  onReload: () => void;
}) {
  return (
    <div className="tv-screen tv-plugins-screen">
      <div className="tv-home-top">
        <div>
          <div className="tv-eyebrow">SOURCES & PLUGINS</div>
          <h1 className="tv-page-title">片源</h1>
        </div>
        <div className="tv-home-clock">{sources.length} 个标准片源已就绪</div>
      </div>
      <div className="tv-plugin-hero">
        <div>
          <h2>HPP 插件运行在 HGhub 的原生 Rust 内核里</h2>
          <p>TV 外壳只负责大屏界面和遥控器焦点。当前已过滤成人条目；新安装或更新后，可以在这里一键导入 poisonhs/HGhub-Plugin 的标准片源。</p>
        </div>
        <div className="tv-plugin-actions">
          <FocusButton focusKey="plugins-import" className="tv-btn tv-btn-primary" disabled={importBusy} onEnter={onInstall} onArrow={(dir) => { if (dir === "left") { focusSoon("rail-plugins", 0); return false; } return true; }}>
            {importBusy ? "正在导入…" : "导入 poisonhs 标准源"}
          </FocusButton>
          <FocusButton focusKey="plugins-refresh" className="tv-btn" onEnter={onReload} onArrow={(dir) => { if (dir === "left") { focusSoon("rail-plugins", 0); return false; } return true; }}>
            <IRefresh size={18} /><span>刷新片源</span>
          </FocusButton>
        </div>
      </div>
      {importMsg && <div className="tv-import-banner">{importMsg}</div>}
      <div className="tv-plugin-grid">
        {sources.map((p) => (
          <div className="tv-plugin-card" key={p.meta.id}>
            <div className="tv-plugin-card-top">
              <span className="tv-plugin-glyph">{p.meta.name.slice(0, 1)}</span>
              <span className={`tv-plugin-status${p.status === "ready" ? " tv-plugin-status-ready" : ""}`}><i />{statusText(p.status)}</span>
            </div>
            <div className="tv-plugin-name">{p.meta.name}</div>
            <div className="tv-plugin-id">{p.meta.id} · v{p.meta.version}</div>
            <div className="tv-plugin-desc">{p.meta.description || "HPP 单文件数据源"}</div>
          </div>
        ))}
        {sources.length === 0 && (
          <div className="tv-note-panel"><h2>还没有片源</h2><p>按「导入 poisonhs 标准源」开始。</p></div>
        )}
      </div>
      <div className="tv-plugin-foot">
        <span><ICheck size={16} /> 遥控器：方向键移动焦点，OK 确认，返回键回上一层</span>
        <span>HPP backend · TV-only shell</span>
      </div>
    </div>
  );
}
