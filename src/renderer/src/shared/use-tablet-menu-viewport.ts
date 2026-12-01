import { type RefObject, useLayoutEffect } from "react";
import { hasOptimizedTouch } from "./tablet-input";

/** Bound scrollable leaf menus to the measured tablet viewport, including IME avoid areas. */
export function useTabletMenuViewport(
  rootRef: RefObject<HTMLElement | null>,
  portalRef: RefObject<HTMLElement | null>,
  menuKey: string,
) {
  useLayoutEffect(() => {
    if (!menuKey) return;
    const originals = new Map<
      HTMLElement,
      {
        maxHeight: string;
        maxWidth: string;
        overflowY: string;
        overscrollBehavior: string;
        translate: string;
      }
    >();
    const restore = (menu: HTMLElement) => Object.assign(menu.style, originals.get(menu));
    const update = () => {
      if (!hasOptimizedTouch()) return;
      const nativeHeight = Number.parseFloat(
        document.documentElement.style.getPropertyValue("--harmony-content-height"),
      );
      const height = Math.min(
        window.innerHeight,
        nativeHeight > 0 ? nativeHeight : Infinity,
        window.visualViewport?.height || Infinity,
      );
      const width = window.innerWidth;
      const menus = new Set(
        rootRef.current?.querySelectorAll<HTMLElement>(
          ".document-file-menu, .insert-menu, .edit-menu, .view-menu, .tools-menu, .format-submenu",
        ) ?? [],
      );
      if (portalRef.current) menus.add(portalRef.current);
      for (const menu of menus) {
        if (menu.closest("[inert], [aria-hidden='true']")) continue;
        if (!originals.has(menu))
          originals.set(menu, {
            maxHeight: menu.style.maxHeight,
            maxWidth: menu.style.maxWidth,
            overflowY: menu.style.overflowY,
            overscrollBehavior: menu.style.overscrollBehavior,
            translate: menu.style.translate,
          });
        restore(menu);
        menu.style.maxWidth = `${Math.max(40, width - 16)}px`;
        const rect = menu.getBoundingClientRect();
        const shift = Math.max(8 - rect.left, Math.min(0, width - 8 - rect.right));
        if (shift) menu.style.translate = `${shift}px 0`;
        if (rect.bottom > height - 8)
          menu.style.maxHeight = `${Math.max(40, height - rect.top - 8)}px`;
        menu.style.overflowY = "auto";
        menu.style.overscrollBehavior = "contain";
      }
    };
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.addEventListener("workbench-tablet-metrics", update);
    return () => {
      for (const menu of originals.keys()) restore(menu);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.removeEventListener("workbench-tablet-metrics", update);
    };
  }, [rootRef, portalRef, menuKey]);
}
