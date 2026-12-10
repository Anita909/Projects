"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { parseSheetQuery, withSheetQuery, type SajuTab, type SheetState } from "./sheetUrl";
import { SajuSheet } from "@/components/saju/SajuSheet";
import type { MealDraftDto } from "@/lib/apiClient";
import { ChatHeader } from "@/components/chat/ChatHeader";
import { ChatThread } from "@/components/chat/ChatThread";
import { HonestTodaySheetBody } from "@/components/chat/HonestAgendaList";
import { PetQuickActions } from "@/components/home/PetQuickActions";
import { GrowthSheet } from "@/components/growth/GrowthSheet";
import { GoalSheet } from "@/components/growth/GoalSheet";
import { MealSheet } from "@/components/meal/MealSheet";
import { ReadingSheet } from "@/components/reading/ReadingSheet";
import { ShopSheet } from "@/components/room/ShopSheet";
import type { ShopCategoryKey } from "@/lib/decor/types";
import { useGame } from "@/components/game/GameProvider";
import { ClashSheet } from "@/components/game/ClashSheet";
import { DecorStudioHost } from "@/components/decor";
import { CollectionSheet } from "@/components/game/CollectionSheet";
import { GiftClaimSheet } from "@/components/game/GiftClaimSheet";
import { useVillage } from "@/components/home/VillageProvider";
import { isSajuCategory } from "@/components/home/homeModel";
import { categoryColor } from "@/components/home/petColors";
import { BottomSheet } from "./BottomSheet";
import { ConfirmDialog } from "./ConfirmDialog";
import { InstallSheet } from "./InstallSheet";
import { WeatherSheet } from "@/components/weather/WeatherSheet";
import { useSession } from "./AppSession";
import {
  SheetsContext,
  type ChatAutoAction,
  type ConfirmOptions,
  type LegacyPanelKind,
  type SheetsApi,
} from "./sheetsContext";

type Active = "none" | "chat" | "pet" | "today" | "panel" | "install" | "saju" | "weather" | "collection" | "gift" | "clash";

/**
 * One sheet at a time (UX spec §5.1): opening another sheet swaps it. Confirm dialogs stack on top.
 * All panels now route to native v4 Sea-Glass sheets (MealSheet, GrowthSheet, ShopSheet, GoalSheet, SajuSheet).
 */
export function SheetsHost({ children }: { children: React.ReactNode }) {
  const { pets } = useSession();
  const village = useVillage();
  const {
    activeSheet: gameActiveSheet,
    openCollection: openGameCollection,
    openGift: openGameGift,
    openClash: openGameClash,
    closeSheet: closeGameSheet,
  } = useGame();
  const [active, setActive] = useState<Active>("none");
  const activeRef = useRef<Active>(active);
  activeRef.current = active;
  const gameActiveRef = useRef(gameActiveSheet);
  gameActiveRef.current = gameActiveSheet;
  const prevGameKindRef = useRef<"collection" | "gift" | "clash" | null>(gameActiveSheet?.kind ?? null);
  const [chat, setChat] = useState<{ petId: number | null; action: ChatAutoAction }>({ petId: null, action: null });
  const [quickPetId, setQuickPetId] = useState<number | null>(null);
  const [panel, setPanel] = useState<{
    kind: LegacyPanelKind | null;
    petId: number | null;
    draft: MealDraftDto | null;
    shopCategory?: ShopCategoryKey;
  }>({
    kind: null,
    petId: null,
    draft: null,
  });
  const [saju, setSaju] = useState<{ petId: number | null; tab: SajuTab }>({ petId: null, tab: "today" });
  const [chatSnap, setChatSnap] = useState<{ snap: number; seq: number } | null>(null);
  const [confirmOpts, setConfirmOpts] = useState<ConfirmOptions | null>(null);
  const confirmResolve = useRef<((a: "confirm" | "alt" | "cancel") => void) | null>(null);

  const chatPet = pets.find((p) => p.id === chat.petId) ?? null;
  const quickPet = pets.find((p) => p.id === quickPetId) ?? null;
  const pathname = usePathname() ?? "/home";

  const pushed = useRef(false);
  const openedOn = useRef<string | null>(null);

  const record = useCallback((state: SheetState) => {
    const url = withSheetQuery(window.location.pathname + window.location.search + window.location.hash, state);
    if (pushed.current) window.history.replaceState(window.history.state, "", url);
    else window.history.pushState(window.history.state, "", url);
    pushed.current = true;
    openedOn.current = window.location.pathname;
  }, []);

  const closeGameIfOpen = useCallback(() => {
    if (gameActiveRef.current) {
      prevGameKindRef.current = null;
      closeGameSheet();
    }
  }, [closeGameSheet]);

  const close = useCallback(() => {
    closeGameIfOpen();
    setActive("none");
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else if (parseSheetQuery(window.location.search)) {
      window.history.replaceState(window.history.state, "", withSheetQuery(window.location.href, null));
    }
  }, [closeGameIfOpen]);

  const showChat = useCallback(
    (petId: number, action: ChatAutoAction = null) => {
      closeGameIfOpen();
      village.selectPet(null);
      setChat({ petId, action });
      setChatSnap(null);
      setActive("chat");
    },
    [village, closeGameIfOpen]
  );

  const openSajuSheet = useCallback(
    (petId: number | null, tab: SajuTab = "today") => {
      closeGameIfOpen();
      village.selectPet(null);
      const targetId = petId ?? pets.find((p) => isSajuCategory(p.category))?.id ?? null;
      setSaju({ petId: targetId, tab });
      setActive("saju");
      record({ kind: "saju", petId: targetId, tab });
    },
    [village, pets, record, closeGameIfOpen]
  );

  const openNativePanel = useCallback(
    (kind: LegacyPanelKind, petId: number | null, opts?: { draft?: MealDraftDto | null }) => {
      closeGameIfOpen();
      village.selectPet(null);
      if (kind === "life") {
        openSajuSheet(petId, "today");
        return;
      }
      setPanel({ kind, petId, draft: opts?.draft ?? null });
      setActive("panel");
      record({ kind: "panel", petId, panel: kind });
    },
    [village, openSajuSheet, record, closeGameIfOpen]
  );

  /** Apply a sheet state coming from the URL (deep link, Forward). */
  const applyUrl = useCallback(
    (s: SheetState | null) => {
      if (!s) {
        closeGameIfOpen();
        setActive("none");
        return;
      }
      if (s.kind === "collection") {
        prevGameKindRef.current = "collection";
        setActive("collection");
        openGameCollection("all");
        return;
      }
      if (s.kind === "gift") {
        prevGameKindRef.current = "gift";
        setActive("gift");
        openGameGift(s.petId ?? null);
        return;
      }
      if (s.kind === "clash") {
        prevGameKindRef.current = "clash";
        setActive("clash");
        openGameClash();
        return;
      }
      closeGameIfOpen();
      if (s.kind === "chat" && s.petId) showChat(s.petId);
      else if (s.kind === "pet" && s.petId) {
        setQuickPetId(s.petId);
        setActive("pet");
      } else if (s.kind === "panel" && s.panel) {
        if (s.panel === "life") {
          setSaju({ petId: s.petId, tab: "today" });
          setActive("saju");
        } else {
          setPanel({ kind: s.panel as LegacyPanelKind, petId: s.petId, draft: null });
          setActive("panel");
        }
      } else if (s.kind === "today") setActive("today");
      else if (s.kind === "install") setActive("install");
      else if (s.kind === "weather") setActive("weather");
      else if (s.kind === "saju") {
        setSaju({ petId: s.petId, tab: s.tab ?? "today" });
        setActive("saju");
      }
    },
    [showChat, closeGameIfOpen, openGameCollection, openGameGift, openGameClash]
  );

  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current || pets.length === 0) return;
    deepLinked.current = true;
    const s = parseSheetQuery(window.location.search);
    if (s?.petId && s.kind !== "gift" && !pets.some((p) => p.id === s.petId)) {
      window.history.replaceState(window.history.state, "", withSheetQuery(window.location.href, null));
      return;
    }
    if (s) openedOn.current = window.location.pathname;
    applyUrl(s);
  }, [pets, applyUrl]);

  useEffect(() => {
    const nextKind = gameActiveSheet?.kind ?? null;
    if (nextKind === prevGameKindRef.current) return;
    prevGameKindRef.current = nextKind;
    if (nextKind === "collection") {
      if (activeRef.current !== "collection") {
        village.selectPet(null);
        setActive("collection");
        const cur = parseSheetQuery(window.location.search);
        if (cur?.kind === "collection") openedOn.current = window.location.pathname;
        else record({ kind: "collection", petId: null });
      }
      return;
    }
    if (nextKind === "gift") {
      if (activeRef.current !== "gift") {
        village.selectPet(null);
        setActive("gift");
        const cur = parseSheetQuery(window.location.search);
        if (cur?.kind === "gift") openedOn.current = window.location.pathname;
        else record({ kind: "gift", petId: gameActiveSheet?.kind === "gift" ? gameActiveSheet.giftId : null });
      }
      return;
    }
    if (nextKind === "clash") {
      if (activeRef.current !== "clash") {
        village.selectPet(null);
        setActive("clash");
        const cur = parseSheetQuery(window.location.search);
        if (cur?.kind === "clash") openedOn.current = window.location.pathname;
        else record({ kind: "clash", petId: null });
      }
      return;
    }
    if (activeRef.current === "collection" || activeRef.current === "gift" || activeRef.current === "clash") {
      close();
    }
  }, [gameActiveSheet, village, record, close]);

  useEffect(() => {
    const onPop = () => {
      pushed.current = false;
      applyUrl(parseSheetQuery(window.location.search));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [applyUrl]);

  useEffect(() => {
    if (openedOn.current && openedOn.current !== pathname) {
      openedOn.current = null;
      pushed.current = false;
      closeGameIfOpen();
      setActive("none");
    }
  }, [pathname, closeGameIfOpen]);

  const api = useMemo<SheetsApi>(
    () => ({
      openChat: (petId, opts) => {
        if (opts?.action === "saju") {
          openSajuSheet(petId, "today");
          return;
        }
        if (opts?.action === "camera") {
          openNativePanel("meal", petId);
          return;
        }
        showChat(petId, opts?.action ?? null);
        record({ kind: "chat", petId });
      },
      openPet: (petId) => {
        closeGameIfOpen();
        village.selectPet(null);
        setQuickPetId(petId);
        setActive("pet");
        record({ kind: "pet", petId });
      },
      openToday: () => {
        closeGameIfOpen();
        setActive("today");
        record({ kind: "today", petId: null });
      },
      openPanel: (kind, petId, opts) => {
        openNativePanel(kind, petId, opts);
      },
      openWeather: () => {
        closeGameIfOpen();
        setActive("weather");
        record({ kind: "weather", petId: null });
      },
      openInstall: () => {
        closeGameIfOpen();
        setActive("install");
        record({ kind: "install", petId: null });
      },
      openSaju: (petId, tab = "today") => {
        openSajuSheet(petId, tab);
      },
      openCollection: () => {
        village.selectPet(null);
        prevGameKindRef.current = "collection";
        setActive("collection");
        openGameCollection("all");
        record({ kind: "collection", petId: null });
      },
      openGift: (giftId) => {
        village.selectPet(null);
        prevGameKindRef.current = "gift";
        setActive("gift");
        openGameGift(giftId ?? null);
        record({ kind: "gift", petId: giftId ?? null });
      },
      confirm: (opts) =>
        new Promise((resolve) => {
          confirmResolve.current = resolve;
          setConfirmOpts(opts);
        }),
      closeAll: () => {
        close();
        village.selectPet(null);
      },
    }),
    [village, showChat, openSajuSheet, openNativePanel, record, close, closeGameIfOpen, openGameCollection, openGameGift]
  );

  return (
    <SheetsContext.Provider value={api}>
      {children}

      <BottomSheet
        open={active === "pet" && Boolean(quickPet)}
        onClose={close}
        snaps={[0.6, 0.92]}
        ariaLabel={quickPet ? `${quickPet.name} 빠른 보기` : "펫"}
        footer={
          quickPet ? (
            <div className="rs-quick__footer">
              <button
                type="button"
                className="rs-btn rs-btn--primary rs-btn--block"
                onClick={() => api.openChat(quickPet.id)}
              >
                대화하기
              </button>
            </div>
          ) : null
        }
      >
        {quickPet ? <PetQuickActions pet={quickPet} onDone={close} /> : null}
      </BottomSheet>

      <BottomSheet open={active === "today"} onClose={close} snaps={[0.6, 0.92]} title="오늘 펫들의 계획">
        <HonestTodaySheetBody onPick={(id) => api.openPet(id)} />
      </BottomSheet>

      <BottomSheet
        open={active === "chat" && Boolean(chatPet)}
        onClose={close}
        snaps={[0.6, 0.92]}
        /* A pet chat is a room with its own board and tools: open tall so the thread stays visible. */
        initialSnap={0.92}
        requestSnap={chatSnap}
        className="rs-sheet--chat"
        showClose={false}
        header={
          chatPet ? (
            <ChatHeader
              pet={chatPet}
              onClose={close}
              onRoom={() => {
                close();
                void village.enterRoom(chatPet.id, categoryColor(chatPet.category));
              }}
            />
          ) : null
        }
        ariaLabel={chatPet ? `${chatPet.name}와 대화` : "대화"}
      >
        {chatPet ? (
          <ChatThread
            key={chatPet.id}
            petId={chatPet.id}
            autoAction={chat.action}
            onAutoActionUsed={() => setChat((c) => ({ ...c, action: null }))}
            onInputFocus={() => setChatSnap((s) => ({ snap: 0.92, seq: (s?.seq ?? 0) + 1 }))}
          />
        ) : null}
      </BottomSheet>

      <MealSheet
        open={active === "panel" && panel.kind === "meal"}
        petId={panel.petId}
        draft={panel.draft}
        onClose={close}
      />

      <ReadingSheet open={active === "panel" && panel.kind === "book"} petId={panel.petId} onClose={close} />

      <GrowthSheet
        open={active === "panel" && panel.kind === "evolution"}
        petId={panel.petId}
        onClose={close}
      />

      <ShopSheet
        open={active === "panel" && panel.kind === "shop"}
        petId={panel.petId}
        initialCategory={panel.shopCategory}
        onClose={close}
      />

      <GoalSheet
        open={active === "panel" && panel.kind === "goal"}
        petId={panel.petId}
        onClose={close}
      />

      <InstallSheet open={active === "install"} onClose={close} />

      <WeatherSheet open={active === "weather"} onClose={close} />

      <SajuSheet
        open={active === "saju"}
        petId={saju.petId}
        tab={saju.tab}
        onTab={(tab) => {
          setSaju((s) => ({ ...s, tab }));
          window.history.replaceState(
            window.history.state,
            "",
            withSheetQuery(window.location.href, { kind: "saju", petId: saju.petId, tab })
          );
        }}
        onClose={close}
      />

      <GiftClaimSheet />
      <CollectionSheet />
      <ClashSheet />
      <DecorStudioHost
        shopOpen={active === "panel" && panel.kind === "shop"}
        onOpenShop={(targetPetId, shopCategory) => {
          setPanel({ kind: "shop", petId: targetPetId, draft: null, shopCategory });
          setActive("panel");
          record({ kind: "panel", petId: targetPetId, panel: "shop" });
        }}
      />

      <ConfirmDialog
        opts={confirmOpts}
        onAnswer={(a) => {
          setConfirmOpts(null);
          confirmResolve.current?.(a);
          confirmResolve.current = null;
        }}
      />
    </SheetsContext.Provider>
  );
}
