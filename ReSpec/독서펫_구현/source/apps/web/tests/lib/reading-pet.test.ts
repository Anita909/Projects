import { describe, expect, it } from "vitest";
import {
  dailyPlan,
  difficultyFor,
  guessPageNumber,
  progressPercent,
  quizFromText,
  ruleCheckSummary,
  summaryKey,
} from "@/lib/reading/model";

describe("reading pet model", () => {
  it("splits remaining pages over the days left, today included", () => {
    const p = dailyPlan({ totalPages: 160, currentPage: 40, targetDate: "2026-12-13" }, "2026-12-08");
    expect(p.daysLeft).toBe(6);
    expect(p.pagesPerDay).toBe(20);
    expect(p.fromPage).toBe(41);
    expect(p.toPage).toBe(60);
    expect(p.difficulty).toBe("normal");
    expect(p.points).toBe(15);
  });

  it("puts everything on today when the target date passed", () => {
    const p = dailyPlan({ totalPages: 100, currentPage: 90, targetDate: "2026-12-01" }, "2026-12-08");
    expect(p.overdue).toBe(true);
    expect(p.pagesPerDay).toBe(10);
  });

  it("maps pages per day to difficulty", () => {
    expect(difficultyFor(10)).toBe("easy");
    expect(difficultyFor(30)).toBe("normal");
    expect(difficultyFor(50)).toBe("hard");
  });

  it("rejects lazy summaries before the LLM", () => {
    expect(ruleCheckSummary("재밌었다", "어린 왕자").ok).toBe(false);
    expect(ruleCheckSummary("좋아 좋아 좋아 좋아 좋아 좋아 좋아 좋아", "어린 왕자").ok).toBe(false);
    expect(
      ruleCheckSummary("어린 왕자가 여우를 만나 길들인다는 게 무슨 뜻인지 배웠다. 여우는 관계를 맺는 데 시간이 필요하다고 했다.", "어린 왕자").ok
    ).toBe(true);
  });

  it("treats spacing and punctuation changes as the same summary", () => {
    expect(summaryKey("여우를 만났다. 길들였다!")).toBe(summaryKey("여우를 만났다 길들였다"));
  });

  it("builds a blank quiz whose answer is in the page text", () => {
    const text = "여우는 어린 왕자에게 비밀을 알려 주었다. 마음으로 보아야 잘 보인다는 것이었다. 가장 중요한 것은 눈에 보이지 않는다고 여우는 말했다.";
    const q = quizFromText(text);
    expect(q).not.toBeNull();
    expect(q!.choices).toHaveLength(3);
    expect(new Set(q!.choices).size).toBe(3);
    expect(q!.source && text.includes(q!.choices[q!.answerIndex])).toBe(true);
    expect(q!.question).toContain("＿＿");
  });

  it("finds page numbers in OCR text", () => {
    expect(guessPageNumber("... 끝났다.\n132", 300)).toBe(132);
    expect(guessPageNumber("p.45 본문", 300)).toBe(45);
    expect(guessPageNumber("999쪽", 300)).toBe(null);
  });

  it("reports progress percent", () => {
    expect(progressPercent({ totalPages: 200, currentPage: 50 })).toBe(25);
  });
});
