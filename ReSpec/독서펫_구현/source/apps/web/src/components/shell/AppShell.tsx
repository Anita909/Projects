"use client";

import React, { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { VillageCanvas } from "@/components/home/VillageCanvas";
import { ActionRing } from "@/components/home/ActionRing";
import { categoryColor } from "@/components/home/petColors";
import { isBookCategory, isMealCategory, isSajuCategory } from "@/components/home/homeModel";
import { useVillage } from "@/components/home/VillageProvider";
import { kstHour } from "@/components/home/homeModel";
import { PetAvatar } from "./PetAvatar";
import { TabBar } from "./TabBar";
import { useSession } from "./AppSession";
import { useSheets } from "./sheetsContext";
import { haptic } from "./haptics";
import { registerServiceWorker } from "@/lib/pwa/register";
import { DESKTOP_QUERY, useMedia, WIDE_INBOX_QUERY } from "@/hooks/useMedia";
import { shortcutFor } from "./shortcuts";
import { canViewTransition, navigate, settleViewTransition } from "./viewTransition";
import { Icon } from "./Icon";
import { TABS } from "./TabBar";
import { measureWorldInsets } from "@/components/home/worldInsets";
import { isNightAt } from "@/components/weather/weatherModel";

const COLLAPSE_KEY = "respec.panelCollapsed";
import {
  bumpVisitCount,
  captureInstallPrompt,
  isInstallDismissed,
  readPwaEnv,
  shouldShowInstallGuide,
} from "@/lib/pwa/installPrompt";

function NoticeBanner() {
  const { notice, dismissNotice, pets } = useSession();
  const sheets = useSheets();
  const [visible, setVisible] = useState(false);

  // UX §9: slides in 240 ms, stays 4 s, leaves in 200 ms; [20,40,20] haptic.
  useEffect(() => {
    if (!notice) return;
    setVisible(true);
    haptic("warn");
    const t1 = window.setTimeout(() => setVisible(false), 4000);
    const t2 = window.setTimeout(() => dismissNotice(), 4300);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [notice, dismissNotice]);

  if (!notice) return null;
  const pet = pets.find((p) => p.id === notice.petId);
  return (
    <button
      type="button"
      className={`rs-notice ${visible ? "is-in" : ""}`}
      onClick={() => {
        dismissNotice();
        sheets.openChat(notice.petId);
      }}
      aria-live="polite"
    >
      {pet ? <PetAvatar genome={pet.genome} wearables={pet.wearables} category={pet.category} size={40} /> : null}
      <span className="rs-notice__text">
        <strong>
          <span className="rs-pixel">{notice.petName}</span>
          <small>지금</small>
        </strong>
        <span className="rs-notice__body">{notice.text}</span>
      </span>
    </button>
  );
}

function RouteFade({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const section = (pathname ?? "").split("/")[1] ?? "";
  return (
    <div className="rs-page" key={section}>
      {children}
    </div>
  );
}

/**
 * Layout (docs/superpowers/specs/2026-12-05-respec-responsive-design.md):
 *  - < 600: world behind /home, other tabs cover it, bottom tab bar + bottom sheets.
 *  - 600–1023: floating dock, world full-bleed, pages & sheets in a floating side panel.
 *  - ≥ 1024: left rail, world, persistent right panel (bento on 마을; two-column inbox ≥ 1180).
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/home";
  const { unread, now, ready, pets, weather, notice } = useSession();
  const village = useVillage();
  const { roomPetId, wipe } = village;
  const ringPet = pets.find((p) => p.id === village.selectedPetId) ?? null;
  const sheets = useSheets();
  const isHome = pathname === "/home";
  const isAdopt = pathname.startsWith("/adopt");
  const isThread = /^\/inbox\/\d+/.test(pathname);
  const isInbox = pathname.startsWith("/inbox");
  const h = kstHour(now);
  // day/night follows the real sun at the user's location (weather sync); fixed 19–6 h until weather loads
  const night = isNightAt(now, weather?.now);
  const desktop = useMedia(DESKTOP_QUERY);
  const wideInbox = useMedia(WIDE_INBOX_QUERY) && isInbox;
  const router = useRouter();
  const { threads } = useSession();
  const [vt, setVt] = useState(false);
  // Floating panel collapse (tablet/desktop), remembered per device.
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      // ignore
    }
  }, []);
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      } catch {
        // ignore
      }
      return !c;
    });
  // A sheet opening or a tab change while collapsed brings the panel back (that is where it shows).
  const expand = () => {
    setCollapsed(false);
    try {
      window.localStorage.setItem(COLLAPSE_KEY, "0");
    } catch {
      // ignore
    }
  };
  const prevPath = React.useRef(pathname);
  useEffect(() => {
    if (prevPath.current !== pathname) {
      prevPath.current = pathname;
      if (collapsed) expand();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  useEffect(() => {
    if (!collapsed) return;
    const overlay = document.getElementById("rs-overlay");
    if (!overlay) return;
    const mo = new MutationObserver(() => {
      if (overlay.childElementCount > 0) expand();
    });
    mo.observe(overlay, { childList: true });
    return () => mo.disconnect();
  }, [collapsed]);
  const currentTab = TABS.find((t) => pathname === t.href || pathname.startsWith(`${t.href}/`)) ?? TABS[0];

  // Shell flags on <html>: Electron (PC app), view-transition support, theme for color-scheme.
  useEffect(() => {
    const root = document.documentElement;
    if ((window as unknown as { respecDesktop?: unknown }).respecDesktop || /Electron/i.test(navigator.userAgent)) {
      root.dataset.shell = "electron";
    }
    setVt(canViewTransition());
  }, []);
  useEffect(() => {
    document.documentElement.style.colorScheme = night ? "dark" : "light";
  }, [night]);
  useEffect(() => {
    settleViewTransition();
  }, [pathname]);

  // Tell the engine which bands the floating chrome covers so it frames the island in the rest.
  useEffect(() => {
    const api = village.api;
    if (!api?.setViewportInsets) return;
    let last = "";
    const push = () => {
      const ins = measureWorldInsets(true);
      const key = `${Math.round(ins.top)},${Math.round(ins.right)},${Math.round(ins.bottom)},${Math.round(ins.left)}`;
      if (key === last) return;
      last = key;
      api.setViewportInsets?.(ins);
    };
    push();
    // after panel slide / route fade settle
    const t1 = window.setTimeout(push, 120);
    const t2 = window.setTimeout(push, 380);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => push()) : null;
    const col = document.querySelector(".rs-column");
    if (ro && col) ro.observe(col);
    const overlay = document.getElementById("rs-overlay");
    const mo = typeof MutationObserver !== "undefined" && overlay
      ? new MutationObserver(() => push())
      : null;
    if (mo && overlay) mo.observe(overlay, { childList: true, subtree: true });
    window.addEventListener("resize", push);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", push);
    };
  }, [village.api, pathname, collapsed, roomPetId, village.decorOn, ready]);

  // 1–4 tabs, / chat, Esc closes the ring (sheets handle their own Esc).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && village.selectedPetId) {
        village.selectPet(null);
        return;
      }
      const action = shortcutFor({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        target: e.target as HTMLElement | null,
      });
      if (!action) return;
      e.preventDefault();
      if (action.kind === "togglePanel") {
        if (window.matchMedia("(min-width: 600px)").matches) toggleCollapsed();
        return;
      }
      if (action.kind === "tab") {
        if (action.href !== pathname) navigate(() => router.push(action.href));
        return;
      }
      const input = document.querySelector<HTMLInputElement>(".rs-composer__input");
      if (input) {
        input.focus();
        return;
      }
      const target = threads.find((t) => t.unread > 0)?.petId ?? pets[0]?.id;
      if (target) sheets.openChat(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pathname, router, threads, pets, sheets, village]);

  useEffect(() => {
    captureInstallPrompt();
    void registerServiceWorker();
    const visits = bumpVisitCount();
    const env = readPwaEnv();
    if (shouldShowInstallGuide(env, visits, isInstallDismissed())) {
      const t = window.setTimeout(() => sheets.openInstall(), 1800);
      return () => window.clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const color = night ? "#0b1626" : "#eef3f1";
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", color));
  }, [night]);

  useEffect(() => {
    if (!isHome) return;
    const onReselect = () => {
      village.selectPet(null);
      sheets.closeAll();
    };
    window.addEventListener("respec:tab-reselect", onReselect);
    return () => window.removeEventListener("respec:tab-reselect", onReselect);
  }, [isHome, village, sheets]);

  return (
    <div
      className="rs-root rs-shell"
      data-time={night ? "night" : "day"}
      data-route={isHome ? "home" : isAdopt ? "adopt" : "page"}
      data-room={roomPetId ? "1" : undefined}
      data-chrome={isAdopt || isThread ? "bare" : "tabs"}
      data-inbox-wide={wideInbox ? "" : undefined}
      data-vt={vt ? "" : undefined}
      data-collapsed={collapsed ? "" : undefined}
      data-notice={notice ? "1" : undefined}
    >
      <div className="rs-titlebar" aria-hidden />
      <a className="rs-skip" href="#rs-main">
        본문으로 건너뛰기
      </a>
      <div className="rs-stage">
        <div className="rs-stage__world" aria-hidden={!isHome}>
          <VillageCanvas />
          <div className="rs-stage__vignette" />
        </div>
        {pets.length > 0 && (isHome || desktop) ? (
          <nav className="sr-only" aria-label="마을 펫 목록">
            {pets.map((p) => (
              <button key={p.id} type="button" onClick={() => village.selectPet(p.id)}>
                {p.name} 행동 메뉴 열기
              </button>
            ))}
          </nav>
        ) : null}
        {ringPet && (isHome || desktop) && !village.decorOn ? (
          <ActionRing
            pet={ringPet}
            inRoom={Boolean(roomPetId)}
            onClose={() => village.selectPet(null)}
            onAction={(key) => {
              village.selectPet(null);
              if (key === "chat") sheets.openChat(ringPet.id);
              else if (key === "more") sheets.openPet(ringPet.id);
              else if (key === "room") void village.enterRoom(ringPet.id, categoryColor(ringPet.category));
              else if (key === "decor") village.setDecorOn(true);
              else if (key === "record") {
                if (ringPet.category === "weather") sheets.openWeather();
                else if (isMealCategory(ringPet.category)) sheets.openChat(ringPet.id, { action: "camera" });
                else if (isSajuCategory(ringPet.category)) sheets.openSaju(ringPet.id, "today");
                else if (isBookCategory(ringPet.category)) sheets.openPanel("book", ringPet.id);
                else sheets.openPanel("goal", ringPet.id);
              }
            }}
          />
        ) : null}
      </div>

      <main className="rs-column" id="rs-main" tabIndex={-1}>
        <button
          type="button"
          className="rs-panel-handle rs-float"
          aria-label="패널 접기 (\)"
          title="패널 접기 (\)"
          onClick={toggleCollapsed}
        >
          <Icon name="chevron" size={18} stroke={2.2} />
        </button>
        {ready ? <RouteFade>{children}</RouteFade> : null}
        <div id="rs-overlay" className="rs-overlay" />
        <NoticeBanner />
      </main>
      <button
        type="button"
        className="rs-panel-pill rs-float"
        onClick={toggleCollapsed}
        aria-label={`${currentTab.label} 패널 펼치기 (\\)`}
        title="패널 펼치기 (\)"
      >
        <Icon name={currentTab.icon} size={20} />
        {currentTab.label}
        {unread > 0 ? <span className="rs-badge rs-badge--amber">{unread > 9 ? "9+" : unread}</span> : null}
        <Icon name="back" size={16} stroke={2.2} />
      </button>
      {/* bottom pill on phones, floating dock on tablets, floating rail on desktop */}
      <TabBar unread={unread} />

      {wipe.phase !== "idle" ? (
        <div
          key={wipe.seq}
          className={`rs-wipe rs-wipe--${wipe.phase}`}
          style={{ "--wipe-color": wipe.color } as React.CSSProperties}
          aria-hidden
        />
      ) : null}
    </div>
  );
}
