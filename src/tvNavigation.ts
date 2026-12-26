import { isTv } from "./environment";

type Direction = "up" | "down" | "left" | "right";

const CANDIDATE_SELECTOR = [
  "a[href]",
  'button:not([disabled]):not([aria-disabled="true"])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  "summary",
  '[role="button"]:not([aria-disabled="true"])',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const KEY_DIRECTION: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const KEYCODE_DIRECTION: Record<number, Direction> = {
  19: "up",
  20: "down",
  21: "left",
  22: "right",
};

function isRendered(el: HTMLElement): boolean {
  if (el.matches('[aria-hidden="true"]') || el.closest("[inert], [hidden]")) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function activeScope(): ParentNode | null {
  const layers = Array.from(
    document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"][aria-modal="true"]'),
  ).filter(isRendered);
  if (layers.length) return layers[layers.length - 1];
  return null;
}

function candidates(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CANDIDATE_SELECTOR)).filter((el) => {
    if (!isRendered(el)) return false;
    // A generic tabindex="-1" is only programmatic. Role-based controls and form
    // fields remain usable through TV spatial navigation even with a negative tabindex.
    if (el.tabIndex < 0 && !el.matches('[role], input, select, textarea, summary')) return false;
    return true;
  });
}

function center(el: Element): { x: number; y: number; left: number; right: number; top: number; bottom: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}

function visualFor(el: HTMLElement): HTMLElement {
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    return el.closest("label") || el;
  }
  return el;
}

function scrollableAncestor(el: HTMLElement, horizontal: boolean): HTMLElement | null {
  let node = el.parentElement;
  while (node && node !== document.body) {
    const style = getComputedStyle(node);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    const scrolls = horizontal ? node.scrollWidth > node.clientWidth + 1 : node.scrollHeight > node.clientHeight + 1;
    if (/(auto|scroll)/.test(overflow) && scrolls) return node;
    node = node.parentElement;
  }
  return null;
}

export function installTvNavigation(): void {
  if (!isTv) return;
  document.documentElement.classList.add("hg-tv");

  let marked: HTMLElement | null = null;
  const mark = (el: HTMLElement | null) => {
    const next = el ? visualFor(el) : null;
    if (marked === next) return;
    marked?.classList.remove("hgtv-focus");
    marked?.removeAttribute("data-hgtv-focus");
    marked = next;
    marked?.classList.add("hgtv-focus");
    marked?.setAttribute("data-hgtv-focus", "true");
  };

  // TV convention: focus-moving over a category/source switcher previews that
  // choice without a second OK press. Short debounce avoids firing requests
  // when the user holds or rolls quickly through the list.
  let autoSelectTimer = 0;
  let autoSelectTarget: HTMLElement | null = null;
  const cancelAutoSelect = () => {
    window.clearTimeout(autoSelectTimer);
    autoSelectTimer = 0;
    autoSelectTarget = null;
  };
  const scheduleAutoSelect = (el: HTMLElement) => {
    cancelAutoSelect();
    const marker = el.closest<HTMLElement>("[data-tv-autoselect]");
    if (!marker || marker.getAttribute("aria-pressed") === "true" || marker.getAttribute("aria-selected") === "true") return;
    autoSelectTarget = marker;
    autoSelectTimer = window.setTimeout(() => {
      if (autoSelectTarget !== marker || document.activeElement !== marker) return;
      autoSelectTimer = 0;
      autoSelectTarget = null;
      marker.click();
    }, 180);
  };

  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>(CANDIDATE_SELECTOR) : null;
      cancelAutoSelect();
      if (target) {
        mark(target);
        scheduleAutoSelect(target);
      }
    },
    true,
  );
  document.addEventListener("focusout", () => {
    cancelAutoSelect();
    window.setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) mark(null);
    }, 0);
  });

  const isTyping = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    if (target.closest("input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select, [contenteditable=true]")) return true;
    return false;
  };

  const inWatchingPlayer = (): boolean => {
    if (activeScope()) return false;
    const player = document.querySelector<HTMLElement>(".win-main.is-watching-main .player-root");
    return !!player && isRendered(player);
  };

  const firstFocusable = (root: ParentNode, list?: HTMLElement[]): HTMLElement | null => {
    const items = list || candidates(root);
    return items[0] || null;
  };

  const focusEl = (el: HTMLElement) => {
    el.focus({ preventScroll: true });
    // Bring the focused control inside its own scroll container / the viewport.
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", inline: "nearest" });
    mark(el);
  };

  const move = (direction: Direction): void => {
    const root = activeScope() || document;
    const all = candidates(root);
    const list = all;
    if (!list.length) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !list.includes(active)) {
      focusEl(firstFocusable(root, list) as HTMLElement);
      return;
    }
    const from = center(active);
    let best: HTMLElement | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    const horizontal = direction === "left" || direction === "right";
    const forward = direction === "right" || direction === "down";
    const pick = (pool: HTMLElement[]) => {
      let winner: HTMLElement | null = null;
      let winnerScore = Number.POSITIVE_INFINITY;
      for (const candidate of pool) {
        if (candidate === active) continue;
        const to = center(candidate);
        const primary = horizontal ? (to.x - from.x) * (forward ? 1 : -1) : (to.y - from.y) * (forward ? 1 : -1);
        if (primary <= 4) continue;
        const secondary = horizontal ? Math.abs(to.y - from.y) : Math.abs(to.x - from.x);
        const overlap = horizontal
          ? Math.max(0, Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top))
          : Math.max(0, Math.min(from.right, to.right) - Math.max(from.left, to.left));
        // Prefer controls in the same row/column. If none overlap, the nearest
        // cross-axis neighbour wins, which makes irregular grids navigable.
        const score = overlap > 0
          ? primary + secondary * 0.7 - Math.min(overlap, 48) * 0.25
          : primary + secondary * 4;
        if (score < winnerScore) {
          winnerScore = score;
          winner = candidate;
        }
      }
      return winner;
    };
    // Inside a scrollable list (e.g. the plugin import preview), stay in that
    // list and let the browser scroll it. Otherwise the action button directly
    // below the viewport would win over the next off-screen list row.
    const container = scrollableAncestor(active, horizontal);
    if (container) {
      best = pick(all.filter((candidate) => container.contains(candidate)));
    }
    if (!best) best = pick(list);
    if (best) focusEl(best);
  };

  const focusFirstIfLost = (): void => {
    if (!document.activeElement || document.activeElement === document.body || !isRendered(document.activeElement as HTMLElement)) {
      const root = activeScope() || document;
      const first = firstFocusable(root);
      if (first) focusEl(first);
    }
  };

  const onClick = (event: MouseEvent) => {
    if (event.detail !== 0) return; // mouse/touch click; keyboard and DOM click have detail 0
    if (isTyping(event.target)) return;
    if (event.target instanceof Element && event.target.closest("[data-tv-autoselect]")) return;
    window.setTimeout(() => {
      if (!inWatchingPlayer()) focusFirstIfLost();
    }, 420);
  };
  document.addEventListener("click", onClick, true);

  // When playback takes over the whole main pane, hand arrow keys back to the
  // player. Blur any card/button left focused from the page underneath.
  const watchMode = new MutationObserver(() => {
    if (!inWatchingPlayer()) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest(".win-main.is-watching-main")) active.blur();
  });
  watchMode.observe(document.documentElement, { attributes: true, attributeFilter: ["class"], subtree: true });

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const keyDirection = KEY_DIRECTION[event.key] || KEYCODE_DIRECTION[event.keyCode];
    if (isTyping(event.target)) {
      // A soft keyboard has no real Tab key on a TV remote. Let Up/Down leave
      // single-line text fields to reach the dialog's action buttons. Left/
      // Right keep moving the caret, and range/select controls keep their keys.
      const target = event.target;
      const singleLineInput = target instanceof HTMLInputElement &&
        !["range", "checkbox", "radio", "button", "submit", "reset"].includes(target.type);
      if (singleLineInput && (keyDirection === "up" || keyDirection === "down")) {
        event.preventDefault();
        move(keyDirection);
      }
      return;
    }
    if (inWatchingPlayer()) return; // the player owns arrows/space/Enter while watching
    if (keyDirection) {
      event.preventDefault();
      move(keyDirection);
      return;
    }
    const activate = event.key === "Enter" || event.keyCode === 23 || event.keyCode === 66 || event.keyCode === 13;
    if (!activate) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body || active === document.documentElement) {
      event.preventDefault();
      focusFirstIfLost();
      return;
    }
    if (active.matches("button, a[href], summary, input[type=checkbox], input[type=radio], [role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemradio], [role=option]")) {
      event.preventDefault();
      active.click();
    }
  });

  // Start with a visible focus target on TV screens instead of leaving the
  // WebView focused as one opaque surface.
  window.setTimeout(() => {
    if (!inWatchingPlayer()) focusFirstIfLost();
  }, 700);
}
