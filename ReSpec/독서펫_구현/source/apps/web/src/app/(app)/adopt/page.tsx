"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { OnboardingFlow } from "@/components/onboarding/OnboardingFlow";
import { useSession } from "@/components/shell/AppSession";
import { Skeleton } from "@/components/shell/Skeleton";
import { isMealCategory, isSajuCategory } from "@/components/home/homeModel";

export default function AdoptPage() {
  const router = useRouter();
  const { nickname, user, pets, refresh, refreshLife, refreshInbox } = useSession();

  if (!nickname || !user) {
    return (
      <div className="rs-scroll">
        <Skeleton height={34} width="60%" style={{ marginTop: 56 }} />
        <Skeleton height={120} style={{ marginTop: 24 }} radius={20} />
        <Skeleton height={120} style={{ marginTop: 12 }} radius={20} />
      </div>
    );
  }

  const saju = pets.find((p) => isSajuCategory(p.category));
  const meal = pets.find((p) => isMealCategory(p.category));

  return (
    <div className="rs-adopt">
      <OnboardingFlow
        mode="adopt"
        nickname={nickname}
        user={{ birthYear: user.birthYear, birthDate: user.birthDate }}
        existing={{ saju: saju?.name, meal: meal?.name, weather: pets.find((p) => p.category === "weather")?.name, book: pets.find((p) => p.category === "book")?.name }}
        onExit={() => router.replace("/home")}
        onFinish={async (_nick, petId) => {
          await refresh();
          void refreshLife();
          void refreshInbox();
          router.replace(petId ? `/home?welcome=${petId}` : "/home");
        }}
      />
    </div>
  );
}
