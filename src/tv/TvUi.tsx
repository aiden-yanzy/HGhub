import React, { useRef } from "react";
import {
  FocusContext,
  setFocus,
  useFocusable,
  type FocusableComponentLayout,
} from "@noriginmedia/norigin-spatial-navigation";
import type { ImageRef, MediaItem } from "../plugins/protocol";

export type Direction = "up" | "down" | "left" | "right";

/** Direct image URLs only. Encrypted ResourceRef covers are intentionally
 *  skipped in this first TV shell rather than showing a broken image. */
export function imageUrl(ref: ImageRef | null | undefined): string {
  if (!ref) return "";
  if (typeof ref === "string") return ref;
  if ("transform" in ref && ref.transform) return "";
  return ref.url || "";
}

export function requestId(prefix = "tv"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) return "00:00";
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${s}` : `${m.toString().padStart(2, "0")}:${s}`;
}

/** Scroll only real scrollable containers. Element.scrollIntoView also scrolls
 *  overflow:hidden roots in Chrome 66, shifting the whole TV app horizontally. */
function ensureVisible(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = getComputedStyle(parent);
    if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight + 1) {
      const pr = parent.getBoundingClientRect();
      const topPad = 34;
      const bottomPad = 34;
      if (rect.top < pr.top + topPad) parent.scrollTop += rect.top - (pr.top + topPad);
      else if (rect.bottom > pr.bottom - bottomPad) parent.scrollTop += rect.bottom - (pr.bottom - bottomPad);
    }
    if (/(auto|scroll)/.test(style.overflowX) && parent.scrollWidth > parent.clientWidth + 1) {
      const pr = parent.getBoundingClientRect();
      const sidePad = 56;
      if (rect.left < pr.left + sidePad) parent.scrollLeft += rect.left - (pr.left + sidePad);
      else if (rect.right > pr.right - sidePad) parent.scrollLeft += rect.right - (pr.right - sidePad);
    }
    parent = parent.parentElement;
  }
}

interface FocusButtonProps {
  focusKey: string;
  className?: string;
  onEnter?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onArrow?: (direction: Direction) => boolean | void;
  disabled?: boolean;
  ariaLabel?: string;
  children?: React.ReactNode;
  title?: string;
}

export function FocusButton({
  focusKey,
  className = "",
  onEnter,
  onFocusChange,
  onArrow,
  disabled,
  ariaLabel,
  children,
  title,
}: FocusButtonProps) {
  const { ref, focused } = useFocusable({
    focusKey,
    focusable: !disabled,
    onEnterPress: () => { if (!disabled) onEnter?.(); },
    onFocus: (layout: FocusableComponentLayout) => {
      const node = layout.node as HTMLElement | null;
      if (node) ensureVisible(node);
      onFocusChange?.(true);
    },
    onBlur: () => onFocusChange?.(false),
    onArrowPress: (direction) => {
      const result = onArrow?.(direction as Direction);
      return result !== false;
    },
  });
  return (
    <button
      ref={ref as React.Ref<HTMLButtonElement>}
      type="button"
      tabIndex={-1}
      role="button"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      title={title}
      className={`tv-focusable ${className}${focused ? " tv-focused" : ""}`}
    >
      {children}
    </button>
  );
}

interface FocusRowProps {
  rowKey: string;
  className?: string;
  boundary?: boolean;
  children: React.ReactNode;
  onFocusChange?: (hasChild: boolean) => void;
}

/** A horizontal lane. Left/Right never leak out of the lane; Up/Down do. */
export function FocusRow({ rowKey, className = "", boundary = false, children }: FocusRowProps) {
  const { ref, focusKey } = useFocusable({
    focusKey: rowKey,
    trackChildren: true,
    saveLastFocusedChild: true,
    isFocusBoundary: boundary,
    focusBoundaryDirections: ["left", "right"],
  });
  return (
    <FocusContext.Provider value={focusKey}>
      <div ref={ref as React.Ref<HTMLDivElement>} className={className}>{children}</div>
    </FocusContext.Provider>
  );
}

export function SourcePills({
  prefix,
  sources,
  selectedId,
  onSelect,
  label = "片源",
  leftRailKey,
}: {
  prefix: string;
  sources: { id: string; name: string }[];
  selectedId: string;
  onSelect: (id: string) => void;
  label?: string;
  leftRailKey?: string;
}) {
  const timer = useRef<number | undefined>(undefined);
  // Focus-follows-selection with a debounce; moving quickly across pills only
  // selects the one where focus rests.
  const previewOnFocus = (id: string) => {
    if (id === selectedId) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (timer.current !== undefined) onSelect(id);
    }, 260);
  };
  const cancel = (id: string) => {
    if (id !== selectedId) window.clearTimeout(timer.current);
  };
  return (
    <div className="tv-source-row">
      <span className="tv-source-label">{label}</span>
      <FocusRow rowKey={`${prefix}-sources`} className="tv-pills-scroll">
        {sources.map((source, index) => (
          <FocusButton
            key={source.id}
            focusKey={`${prefix}-source-${source.id}`}
            className={`tv-pill${source.id === selectedId ? " tv-pill-active" : ""}`}
            ariaLabel={`片源：${source.name}`}
            onFocusChange={(focused) => { if (focused) previewOnFocus(source.id); else cancel(source.id); }}
            onEnter={() => { window.clearTimeout(timer.current); onSelect(source.id); }}
            onArrow={(direction) => {
              if (direction === "left" && index === 0 && leftRailKey) {
                void setFocus(leftRailKey).catch(() => {});
                return false;
              }
              return true;
            }}
          >
            <span className="tv-pill-dot" aria-hidden="true" />
            <span className="tv-pill-text">{source.name}</span>
            {source.id === selectedId && <span className="tv-pill-playing" aria-hidden="true" />}
            {index === -1 && <span />}
          </FocusButton>
        ))}
      </FocusRow>
    </div>
  );
}

export function PosterCard({
  focusKey,
  item,
  onEnter,
  onLeft,
  variant = "row",
}: {
  focusKey: string;
  item: MediaItem;
  onEnter?: () => void;
  onLeft?: () => void;
  variant?: "row" | "grid";
}) {
  const cover = imageUrl(item.cover);
  const badge = item.badge || (item.score ? item.score.toFixed(1) : "");
  return (
    <FocusButton
      focusKey={focusKey}
      className={`tv-card tv-card-${variant}`}
      ariaLabel={`${item.title}${item.tags?.length ? "，" + item.tags.slice(0, 2).join("，") : ""}`}
      onEnter={onEnter}
      onArrow={(direction) => {
        if (direction === "left" && onLeft) { onLeft(); return false; }
        return true;
      }}
    >
      <div className="tv-card-poster">
        {cover ? <img src={cover} alt="" loading="lazy" /> : <div className="tv-card-fallback"><span>{item.title.slice(0, 1)}</span></div>}
        <div className="tv-card-shade" />
        {badge && <span className="tv-card-badge">{badge}</span>}
        {item.type && ["movie", "series", "anime", "variety", "short"].includes(item.type) && (
          <span className="tv-card-type">{typeLabel(item.type)}</span>
        )}
      </div>
      <div className="tv-card-title">{item.title}</div>
      <div className="tv-card-sub">
        {item.tags?.slice(0, 2).join(" · ") || item.year || (item.status === "ongoing" ? "更新中" : item.status === "finished" ? "已完结" : item.status === "upcoming" ? "即将上线" : "\u00A0")}
      </div>
    </FocusButton>
  );
}

function typeLabel(type: string): string {
  const map: Record<string, string> = { movie: "电影", series: "剧集", anime: "动漫", variety: "综艺", short: "短剧" };
  return map[type] || "";
}

export interface ListState<T> {
  loading: boolean;
  error: string;
  items: T[];
}
