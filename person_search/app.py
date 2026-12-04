# -*- coding: utf-8 -*-
"""
app.py · 사진으로 영상 속 인물 구간 찾기 (웹페이지 버전)
==========================================================
Colab에서 실행하면 공유 링크(https://xxxx.gradio.live)가 나오고,
브라우저에서 아래 순서로 씀:

  ① 영상 가져오기 : 영상 파일 올리기 또는 영상 주소(URL) 붙여넣기 → 자동으로 얼굴 색인
  ② 사진으로 찾기 : 인물 사진 첨부 → 등장 구간(mm:ss), 대표 장면, 구간 클립 재생, CSV 내려받기
  ③ 평가          : 정답지 CSV 올리기 → 상위 5개 안 정답 비율, 타임코드 오차, 임계값 비교

얼굴 인식 로직은 person_search.py 를 그대로 씀 (insightface buffalo_l · ArcFace 512-d).

실행:  python app.py --base /content/drive/MyDrive/abs_person_search --share
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import os
import re
import shutil
import subprocess
import tempfile

import cv2
import gradio as gr
import numpy as np
import pandas as pd

import person_search as ps

# ---------------------------------------------------------------------------
# 출처 구분 (자료 이용 원칙)
# ---------------------------------------------------------------------------
SOURCES = {
    "KTV 나누리 · 정부 공개 영상": ("ktv", ps.KTV_SOURCE_NOTE),
    "국회 영상회의록": ("assembly", ps.ASSEMBLY_SOURCE_NOTE),
    "조원 촬영 (본인 동의)": ("own", "출처: 조원 직접 촬영 (등장 인물 동의)"),
}
VIDEO_EXTS = (".mp4", ".mkv", ".mov", ".avi", ".webm", ".ts", ".m4v")

NOTICE_MD = """
**자료 이용 원칙** · 인물 검색은 **공인의 공개 영상**(KTV·정부 공개 영상, 국회 영상회의록)과 동의한 조원만 사용합니다.
KTV 나누리 자료는 대부분 **공공누리 제2유형(출처표시 + 상업적 이용금지)** 이므로 과제·발표에서 출처(KTV 나누리)를 밝히고 상업적으로 쓰지 않습니다.
결과는 초벌이며, 방송에 쓸 장면은 사람이 원본을 열어 확인합니다.
"""


class State:
    """모델·색인을 한 번만 불러 두고 재사용."""

    def __init__(self, base: str, use_gpu: bool = True, sample_fps: float = 1.0):
        self.base = base
        self.video_dir = os.path.join(base, "videos")
        self.index_dir = os.path.join(base, "index")
        self.query_dir = os.path.join(base, "queries")
        self.out_dir = os.path.join(base, "results")
        for d in (self.video_dir, self.index_dir, self.query_dir, self.out_dir):
            os.makedirs(d, exist_ok=True)
        self.sample_fps = sample_fps
        self.app = ps.load_face_app(use_gpu=use_gpu)
        self.index = None
        self.reload()

    def reload(self):
        try:
            self.index = ps.load_index(self.index_dir)
        except FileNotFoundError:
            self.index = None


S: State | None = None


# ---------------------------------------------------------------------------
# ① 영상 가져오기
# ---------------------------------------------------------------------------

def _safe_name(name: str) -> str:
    stem = os.path.splitext(os.path.basename(name))[0]
    stem = re.sub(r"[^0-9A-Za-z가-힣_-]+", "_", stem).strip("_")
    return stem[:60] or dt.datetime.now().strftime("video_%Y%m%d_%H%M%S")


def _download_url(url: str, out_dir: str, prefix: str) -> str:
    """yt-dlp로 공개 영상 주소에서 내려받기 (유튜브, 직접 mp4/m3u8 주소 등). 720p 이하로 받아 처리 속도를 아낌."""
    import yt_dlp
    opts = {
        # OpenCV가 확실히 읽는 H.264(avc1)를 먼저 고름. AV1/VP9은 뒤로
        "format": "bv*[vcodec^=avc1][height<=720]+ba[ext=m4a]/b[vcodec^=avc1][height<=720]/bv*[height<=720]+ba/b[height<=720]/best",
        "merge_output_format": "mp4",
        "outtmpl": os.path.join(out_dir, f"{prefix}_%(id)s.%(ext)s"),
        "quiet": True, "no_warnings": True, "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        path = ydl.prepare_filename(info)
    if not os.path.exists(path):                      # 병합 후 확장자가 mp4로 바뀐 경우
        cand = os.path.splitext(path)[0] + ".mp4"
        path = cand if os.path.exists(cand) else path
    return path


def indexed_table() -> pd.DataFrame:
    cols = ["영상", "길이", "읽은 프레임", "얼굴 수", "상태", "출처", "색인 시간(분/영상 1시간)"]
    if S.index is None:
        return pd.DataFrame(columns=cols)
    rows = []
    for v in S.index.videos:
        per_h = v.get("index_min_per_video_hour")
        state = "✅" if v["n_faces"] else "⚠️ 얼굴 0개"
        rows.append([v["video_id"], ps.sec_to_tc(v["duration_sec"], "hh:mm:ss"), v.get("n_sampled_frames"),
                     v["n_faces"], state, v.get("source", ""), round(per_h, 1) if per_h else None])
    return pd.DataFrame(rows, columns=cols)


def _device_md() -> str:
    dev = getattr(S.app, "device", "?")
    if dev == "GPU":
        return "실행 장치: **GPU** ✅"
    return ("실행 장치: **CPU** ⚠️ GPU를 못 쓰고 있어 색인이 매우 느립니다(24분 영상에 15분 이상). "
            "Colab 메뉴 런타임 → 런타임 유형 변경 → T4 GPU 로 바꾸고 노트북을 처음부터 다시 실행하세요.")


def _summary_md() -> str:
    if S.index is None:
        return "아직 가져온 영상이 없습니다. · " + _device_md()
    return _device_md() + "  \n" + (f"가져온 영상 **{len(S.index.videos)}개** · 총 **{S.index.total_hours:.2f}시간** · "
            f"얼굴 벡터 {len(S.index.emb):,}개")


def ingest(files, urls: str, source_label: str, sample_fps: float, progress=gr.Progress()):
    """올린 파일 + URL → videos/<출처>/ 에 저장 → 색인."""
    key, note = SOURCES[source_label]
    vdir = os.path.join(S.video_dir, key)
    os.makedirs(vdir, exist_ok=True)
    log, targets = [], []

    for f in files or []:
        src = f if isinstance(f, str) else f.name
        if not src.lower().endswith(VIDEO_EXTS):
            log.append(f"❌ 영상 파일이 아님: {os.path.basename(src)}")
            continue
        dst = os.path.join(vdir, f"{key}_{_safe_name(src)}{os.path.splitext(src)[1].lower()}")
        shutil.copy(src, dst)
        targets.append(dst)
        log.append(f"📁 올림: {os.path.basename(dst)}")

    for i, url in enumerate(u.strip() for u in (urls or "").splitlines() if u.strip()):
        progress(0, desc=f"내려받는 중: {url}")
        try:
            path = _download_url(url, vdir, key)
            targets.append(path)
            log.append(f"🌐 받음: {os.path.basename(path)}")
        except Exception as e:  # noqa: BLE001  (주소 오류는 화면에 그대로 알려 줌)
            err = str(e)
            if re.search(r"Sign in to confirm|not a bot|cookies|HTTP Error 429|403", err):
                why = ("유튜브가 Colab 서버를 자동 접속(봇)으로 보고 막았습니다. 영상을 내 컴퓨터에서 받아 "
                       "'영상 파일 올리기'로 올리거나, 잠시 뒤 다시 시도하세요.")
            elif re.search(r"JavaScript|js runtime|deno|n challenge|nsig", err, re.I):
                why = "유튜브 해석에 필요한 deno가 없습니다. 노트북의 설치 셀을 다시 실행하세요."
            else:
                why = err[:300]
            log.append(f"❌ 내려받기 실패: {url}\n   → {why}")

    if not targets:
        log.append("가져올 영상이 없습니다. 파일을 올리거나 주소를 붙여넣으세요.")
        return "\n".join(log), indexed_table(), _summary_md(), gr.update()

    cfg = ps.IndexConfig(sample_fps=float(sample_fps))
    for n, path in enumerate(targets):
        def cb(frac, msg, n=n):
            progress((n + frac) / len(targets), desc=f"[{n + 1}/{len(targets)}] 얼굴 색인 {msg}")
        try:
            meta = ps.index_video(S.app, path, S.index_dir, source=note, cfg=cfg, progress_cb=cb)
            log.append(f"✅ 색인 완료: {meta['video_id']} ({ps.sec_to_tc(meta['duration_sec'], 'hh:mm:ss')}, "
                       f"얼굴 {meta['n_faces']}개, {meta['index_sec']:.0f}초)")
        except Exception as e:  # noqa: BLE001
            log.append(f"❌ 색인 실패: {os.path.basename(path)} → {e}")
    S.reload()
    return "\n".join(log), indexed_table(), _summary_md(), gr.update(choices=_video_choices(), value=[])


def _video_choices():
    return [v["video_id"] for v in S.index.videos] if S.index else []


# ---------------------------------------------------------------------------
# ② 사진으로 찾기
# ---------------------------------------------------------------------------

def _thumb(r: dict, qvec: np.ndarray, out_dir: str) -> str | None:
    """구간의 가장 닮은 장면에서 해당 얼굴에 상자를 그려 저장."""
    meta = next(v for v in S.index.videos if v["video_id"] == r["video_id"])
    vnum = S.index.videos.index(meta)
    mask = np.nonzero((S.index.vid == vnum) & np.isclose(S.index.t, r["best_sec"]))[0]
    cap = cv2.VideoCapture(meta["video_path"])
    cap.set(cv2.CAP_PROP_POS_MSEC, r["best_sec"] * 1000)
    ok, frame = cap.read()
    cap.release()
    if not ok:
        return None
    if len(mask):
        i = mask[np.argmax(S.index.emb[mask] @ qvec)]
        x1, y1, x2, y2 = S.index.bbox[i].astype(int)
        cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 255, 255), 4)
    h, w = frame.shape[:2]
    if w > 960:
        frame = cv2.resize(frame, (960, int(h * 960 / w)))
    p = os.path.join(out_dir, f"{r['rank']:02d}_{r['video_id']}_{int(r['best_sec'])}.jpg")
    cv2.imwrite(p, frame)
    return p


def make_clip(video_id: str, start: float, end: float, max_len: float = 60.0) -> str | None:
    """선택한 구간을 브라우저에서 바로 볼 수 있는 mp4(H.264)로 잘라 냄. 앞뒤 1초 여유."""
    meta = next((v for v in S.index.videos if v["video_id"] == video_id), None)
    if meta is None or not shutil.which("ffmpeg"):
        return None
    s = max(0.0, start - 1.0)
    d = min(end + 1.0 - s, max_len)
    out = os.path.join(tempfile.gettempdir(), f"clip_{video_id}_{int(s)}_{int(d)}.mp4")
    if not os.path.exists(out):
        cmd = ["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{s:.2f}", "-i", meta["video_path"],
               "-t", f"{d:.2f}", "-vf", "scale=-2:480", "-c:v", "libx264", "-preset", "veryfast",
               "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", out]
        if subprocess.run(cmd).returncode != 0:
            return None
    return out


TABLE_COLS = ["순위", "영상", "시작", "끝", "길이(초)", "유사도", "검출 수", "구분", "출처"]

# 정지 화면(스튜디오 배경 사진·그래픽) 속 얼굴 처리 방식
STATIC_CHOICES = {
    "빼기 (실제 출연만)": "exclude",
    "구분만 표시": "label",
    "판별 안 함 (예전 방식)": "off",
}


def _diagnosis_md(qinfo, top, threshold) -> str:
    """찾지 못할 때 어디서 막혔는지 보여 주는 진단 정보."""
    lines = ["\n---\n#### 🔎 진단 정보"]
    lines.append("**질의 사진**: " + " · ".join(
        f"{q['file']} ({q['image']}, 얼굴 {q['n_faces']}개, 얼굴 크기 {q['face_px']}px, 검출 신뢰도 {q['det_score']})"
        for q in qinfo))
    vrows = [f"{v['video_id']}: 길이 {ps.sec_to_tc(v['duration_sec'], 'hh:mm:ss')}, "
             f"읽은 프레임 {v.get('n_sampled_frames', '?')}장, 얼굴 {v['n_faces']}개"
             + (" ⚠️" if not v["n_faces"] else "") for v in S.index.videos]
    lines.append("**색인된 영상**  \n" + "  \n".join(vrows))
    if top:
        best = top[0]["score"]
        lines.append(f"**임계값과 상관없이 가장 닮은 얼굴 상위 {len(top)}개** (현재 임계값 {threshold:.2f})  \n"
                     + "  \n".join(f"{k + 1}. {t['video_id']} {t['tc']} → 유사도 **{t['score']:.3f}**"
                                    + (" ✅" if t["score"] >= threshold else "") for k, t in enumerate(top)))
        if best < threshold:
            hint = max(0.25, round(best - 0.03, 2))
            lines.append(f"👉 최고 유사도가 {best:.3f}로 임계값보다 낮습니다. 아래 사진들이 찾는 인물이 맞다면 "
                         f"임계값을 **{hint:.2f}** 정도로 낮춰 보세요. 다른 사람이라면 그 인물이 색인에 없거나 얼굴이 너무 작은 것입니다.")
    elif S.index is not None and len(S.index.emb) == 0:
        lines.append("👉 색인된 얼굴이 0개입니다. 영상에서 얼굴을 하나도 못 찾았습니다(영상 해석 실패 또는 얼굴이 너무 작음).")
    return "\n\n".join(lines)


def find_person(photo, extra_photos, threshold, max_gap, min_hits, videos, static_choice="빼기 (실제 출연만)",
                progress=gr.Progress()):
    empty = pd.DataFrame(columns=TABLE_COLS)
    if S.index is None:
        return "먼저 ① 영상 가져오기에서 영상을 올려 주세요. (① 탭의 진행 기록에 ✅ 색인 완료가 있어야 합니다)", empty, [], None, None, []
    paths = ([photo] if photo else []) + [f if isinstance(f, str) else f.name for f in (extra_photos or [])]
    if not paths:
        return "인물 사진을 첨부해 주세요.", empty, [], None, None, []
    qinfo = ps.query_face_info(S.app, paths)
    try:
        qvec = ps.embed_query(S.app, paths)
    except ValueError:
        return ("사진에서 얼굴을 찾지 못했습니다. 얼굴이 크게 나온 사진으로 다시 시도해 주세요."
                + _diagnosis_md(qinfo, [], threshold)), empty, [], None, None, []

    mode = STATIC_CHOICES.get(static_choice, "exclude")
    # 항상 '구분 표시'로 검색한 뒤, 빼기 모드면 정지 화면 구간을 따로 모아 안내
    cfg = ps.SearchConfig(threshold=float(threshold), max_gap=float(max_gap), min_hits=int(min_hits),
                          static_mode="off" if mode == "off" else "label")
    qname = os.path.splitext(os.path.basename(paths[0]))[0]
    results = ps.search(S.index, qvec, cfg, query_name=qname)
    if videos:
        results = [r for r in results if r["video_id"] in videos]
    excluded = []
    if mode == "exclude":
        excluded = sorted([r for r in results if r["kind"] == ps.STATIC_KIND], key=lambda r: (r["video_id"], r["start_sec"]))
        results = [r for r in results if r["kind"] != ps.STATIC_KIND]
    for k, r in enumerate(results, 1):
        r["rank"] = k
    excl_md = ""
    if excluded:
        excl_md = (f"  \n🖼️ 정지 화면(배경 사진·그래픽) 속 얼굴 **{len(excluded)}개 구간은 뺐습니다** "
                   f"(위치·모습이 그대로인 얼굴): " + ", ".join(f"{r['start_tc']}~{r['end_tc']}" for r in excluded[:20])
                   + (" …" if len(excluded) > 20 else "") + "  \n다시 보려면 '정지 화면 속 얼굴'을 '구분만 표시'로 바꾸세요.")
    top = [t for t in ps.top_matches(S.index, qvec, k=30) if not videos or t["video_id"] in videos][:10]
    diag = _diagnosis_md(qinfo, top, float(threshold))

    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    run_dir = os.path.join(S.out_dir, f"search_{stamp}")
    os.makedirs(run_dir, exist_ok=True)

    if not results:
        # 찾은 구간이 없어도 가장 닮은 장면을 보여 줘서 임계값을 정할 수 있게 함
        gallery = []
        for k, t in enumerate(top[:8], 1):
            p = _thumb({"rank": k, "video_id": t["video_id"], "best_sec": t["sec"]}, qvec, run_dir)
            if p:
                gallery.append((p, f"후보 {k}: {t['video_id']} {t['tc']} (유사도 {t['score']:.2f})"))
        msg = (f"임계값 {threshold:.2f}에서 찾은 구간이 없습니다. 아래 진단 정보와 '가장 닮은 장면' 후보를 확인하세요."
               + excl_md + diag)
        return msg, empty, gallery, None, None, []

    csv_path = os.path.join(run_dir, f"search_{qname}_{stamp}.csv")
    ps.save_results(results, csv_path)

    gallery = []
    top_r = results[:12]
    for k, r in enumerate(top_r):
        progress((k + 1) / len(top_r), desc="대표 장면 뽑는 중")
        p = _thumb(r, qvec, run_dir)
        if p:
            tag = " · 정지 화면" if r.get("kind") == ps.STATIC_KIND else ""
            gallery.append((p, f"#{r['rank']} {r['video_id']} {r['start_tc']}~{r['end_tc']} ({r['score']:.2f}){tag}"))

    df = pd.DataFrame([[r["rank"], r["video_id"], r["start_tc"], r["end_tc"],
                        round(r["end_sec"] - r["start_sec"], 1), round(r["score"], 3), r["n_hits"],
                        r.get("kind", ps.LIVE_KIND), r["source"]] for r in results], columns=TABLE_COLS)
    total = sum(r["end_sec"] - r["start_sec"] for r in results)
    srcs = " / ".join(sorted({r["source"] for r in results if r["source"]}))
    msg = (f"**{len(results)}개 구간** 찾음 (총 {ps.sec_to_tc(total)} 분량, 영상 {len({r['video_id'] for r in results})}개)  \n"
           f"표의 줄을 누르면 그 구간 클립이 재생됩니다.  \n※ {srcs}" + excl_md + diag)
    first = results[0]
    clip = make_clip(first["video_id"], first["start_sec"], first["end_sec"])
    return msg, df, gallery, clip, csv_path, results


def on_select(results, evt: gr.SelectData):
    if not results or evt is None or evt.index is None:
        return None
    row = evt.index[0] if isinstance(evt.index, (list, tuple)) else evt.index
    r = results[row]
    return make_clip(r["video_id"], r["start_sec"], r["end_sec"])


# ---------------------------------------------------------------------------
# ③ 평가
# ---------------------------------------------------------------------------

def run_eval(gt_file, query_files, threshold, max_gap, min_hits, static_choice="빼기 (실제 출연만)"):
    if S.index is None:
        return "먼저 영상을 가져와 주세요.", None, None
    if gt_file is None:
        return "정답지 CSV(query_id,person,video_id,start,end)를 올려 주세요.", None, None
    for f in query_files or []:
        src = f if isinstance(f, str) else f.name
        shutil.copy(src, os.path.join(S.query_dir, os.path.basename(src)))
    gt = ps.load_ground_truth(gt_file if isinstance(gt_file, str) else gt_file.name)
    qe = ps.load_query_embeddings(S.app, S.query_dir)
    missing = [q for q in gt if q not in qe]
    base = ps.SearchConfig(threshold=float(threshold), max_gap=float(max_gap), min_hits=int(min_hits),
                           static_mode=STATIC_CHOICES.get(static_choice, "exclude"))
    rep = ps.evaluate(S.index, qe, gt, base, k=5, verbose=False)
    s = rep["summary"]
    f = ps._fmt
    md = (f"### 임계값 {s['threshold']:.2f} 결과 (질의 {s['n_queries']}개)\n"
          f"| 지표 | 값 |\n|---|---|\n"
          f"| 상위 5개 안 정답 비율 | **{s['top5_hit_rate']:.1%}** |\n"
          f"| 정밀도 / 재현율 | {s['precision']:.1%} / {s['recall']:.1%} |\n"
          f"| 타임코드 오차 시작 (평균 / 중앙값, 초) | {f(s['start_err_mean_sec'])} / {f(s['start_err_median_sec'])} |\n"
          f"| 타임코드 오차 끝 (평균 / 중앙값, 초) | {f(s['end_err_mean_sec'])} / {f(s['end_err_median_sec'])} |\n"
          f"| 평균 IoU | {f(s['mean_iou'])} |\n"
          f"| 영상 1시간 색인 시간 | {f(s['index_min_per_video_hour'], 1)}분 |\n"
          f"| 질의 1건 검색 시간 | {s['search_sec_per_query'] * 1000:.0f}ms |\n")
    if missing:
        md += f"\n⚠️ 질의 사진이 없는 query_id: {', '.join(missing)} (파일 이름을 query_id와 같게, 예: q01.jpg)"
    sweep = []
    for th in (0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60):
        c = ps.SearchConfig(threshold=th, max_gap=base.max_gap, min_hits=base.min_hits, static_mode=base.static_mode)
        x = ps.evaluate(S.index, qe, gt, c, k=5, verbose=False)["summary"]
        sweep.append({"임계값": th, "top-5 정답 비율": round(x["top5_hit_rate"], 3),
                      "정밀도": round(x["precision"], 3), "재현율": round(x["recall"], 3),
                      "시작 오차(초)": None if x["start_err_mean_sec"] is None else round(x["start_err_mean_sec"], 2),
                      "끝 오차(초)": None if x["end_err_mean_sec"] is None else round(x["end_err_mean_sec"], 2)})
    sweep_df = pd.DataFrame(sweep)
    per_q = pd.DataFrame(rep["per_query"])
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    xlsx = os.path.join(S.out_dir, f"eval_{stamp}.csv")
    sweep_df.to_csv(xlsx, index=False, encoding="utf-8-sig")
    per_q.to_csv(xlsx.replace(".csv", "_per_query.csv"), index=False, encoding="utf-8-sig")
    return md, sweep_df, per_q


# ---------------------------------------------------------------------------
# 화면 구성
# ---------------------------------------------------------------------------

def build_ui() -> gr.Blocks:
    with gr.Blocks(title="사진으로 인물 구간 찾기") as demo:
        gr.Markdown("# 🎞️ 사진 한 장으로 영상 속 인물 구간 찾기\n"
                    "ABS 14기 방송 실무 프로젝트 · 과제 1 아카이브 말로 찾기 · 얼굴 인식: insightface ArcFace"
                    f" · 버전 **{ps.VERSION}**")
        status = gr.Markdown(_summary_md())

        with gr.Tab("① 영상 가져오기"):
            with gr.Row():
                with gr.Column():
                    src = gr.Radio(list(SOURCES), value=list(SOURCES)[0], label="출처 (결과에 출처 표기가 붙음)")
                    files = gr.File(label="영상 파일 올리기 (여러 개 가능)", file_count="multiple",
                                    file_types=list(VIDEO_EXTS))
                    urls = gr.Textbox(label="또는 영상 주소 붙여넣기 (한 줄에 하나)", lines=3,
                                      placeholder="https://www.youtube.com/watch?v=...  (KTV 공식 채널 등 공개 영상)")
                    fps = gr.Slider(0.5, 4, value=S.sample_fps, step=0.5,
                                    label="초당 몇 장 볼지 (높을수록 타임코드 정확·처리 느림)")
                    go = gr.Button("가져와서 색인하기", variant="primary")
                with gr.Column():
                    log = gr.Textbox(label="진행 기록", lines=10)
            vids = gr.Dataframe(indexed_table(), label="가져온 영상", interactive=False)

        with gr.Tab("② 사진으로 찾기"):
            with gr.Row():
                with gr.Column(scale=1):
                    photo = gr.Image(type="filepath", label="찾을 인물 사진", height=280, elem_id="photo")
                    extra = gr.File(label="(선택) 같은 인물 사진 더 넣기: 정면·측면을 섞으면 더 잘 찾음",
                                    file_count="multiple", file_types=["image"])
                    th = gr.Slider(0.25, 0.7, value=0.40, step=0.01,
                                   label="유사도 임계값 (낮추면 더 많이 찾고 오탐↑, 올리면 정확하지만 놓침↑)")
                    gap = gr.Slider(0, 10, value=3, step=0.5, label="이 초 이하로 끊기면 한 구간으로 이어 붙임")
                    mh = gr.Slider(1, 5, value=1, step=1, label="구간으로 인정할 최소 검출 수")
                    stat = gr.Radio(list(STATIC_CHOICES), value=list(STATIC_CHOICES)[0],
                                    label="정지 화면 속 얼굴 (스튜디오 배경 사진·그래픽처럼 움직이지 않는 얼굴)")
                    vsel = gr.Dropdown(_video_choices(), multiselect=True,
                                       label="(선택) 특정 영상에서만 찾기 · 비우면 전체")
                    find = gr.Button("찾기", variant="primary")
                with gr.Column(scale=2):
                    msg = gr.Markdown()
                    table = gr.Dataframe(label="찾은 구간 (줄을 누르면 클립 재생)", interactive=False)
                    clip = gr.Video(label="구간 클립", height=360)
                    csv_out = gr.File(label="결과 CSV 내려받기")
            gallery = gr.Gallery(label="구간별 가장 닮은 장면 (노란 상자 = 찾은 얼굴)", columns=4, height="auto")
            res_state = gr.State([])

        with gr.Tab("③ 평가"):
            gr.Markdown("영상을 **직접 보고 먼저** 적은 정답지로 성능을 잽니다. 정답지 형식:\n"
                        "```\nquery_id,person,video_id,start,end\nq01,인물A,ktv_briefing_1105,01:20,02:45\n```\n"
                        "질의 사진은 파일 이름을 `q01.jpg` 처럼 query_id와 같게 해서 올립니다.")
            with gr.Row():
                gt_file = gr.File(label="정답지 CSV", file_types=[".csv"])
                qfiles = gr.File(label="질의 사진들 (q01.jpg, q02.jpg …)", file_count="multiple",
                                 file_types=["image"])
            with gr.Row():
                eth = gr.Slider(0.25, 0.7, value=0.40, step=0.01, label="임계값")
                egap = gr.Slider(0, 10, value=3, step=0.5, label="이어붙임(초)")
                emh = gr.Slider(1, 5, value=1, step=1, label="최소 검출 수")
                estat = gr.Radio(list(STATIC_CHOICES), value=list(STATIC_CHOICES)[0], label="정지 화면 속 얼굴")
            ego = gr.Button("평가하기", variant="primary")
            emd = gr.Markdown()
            esweep = gr.Dataframe(label="임계값별 비교 (발표용)")
            eper = gr.Dataframe(label="질의별 결과")

        gr.Markdown(NOTICE_MD)

        go.click(ingest, [files, urls, src, fps], [log, vids, status, vsel], api_name="ingest")
        find.click(find_person, [photo, extra, th, gap, mh, vsel, stat],
                   [msg, table, gallery, clip, csv_out, res_state], api_name="find")
        table.select(on_select, [res_state], [clip])
        # 페이지를 새로 열 때마다 최신 색인 상태 반영
        demo.load(lambda: (_summary_md(), indexed_table(), gr.update(choices=_video_choices())),
                  None, [status, vids, vsel])
        find.click(lambda: _summary_md(), None, status)
        ego.click(run_eval, [gt_file, qfiles, eth, egap, emh, estat], [emd, esweep, eper], api_name="evaluate")
    return demo


def launch(base: str, share: bool = True, use_gpu: bool = True, sample_fps: float = 1.0,
           port: int | None = None, **kw):
    """Colab에서: import app; app.launch('/content/drive/MyDrive/abs_person_search')"""
    global S
    S = State(base, use_gpu=use_gpu, sample_fps=sample_fps)
    demo = build_ui()
    demo.queue().launch(share=share, server_port=port, allowed_paths=[base, tempfile.gettempdir()], **kw)
    return demo


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="./abs_person_search")
    ap.add_argument("--share", action="store_true")
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--port", type=int, default=None)
    a = ap.parse_args()
    launch(a.base, share=a.share, use_gpu=not a.cpu, port=a.port)
