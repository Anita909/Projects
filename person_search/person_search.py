# -*- coding: utf-8 -*-
"""
person_search.py
================
ABS 14기 방송 실무 프로젝트 · 과제 1 (아카이브 말로 찾기) · "더 가면" 항목
  → 사진 한 장으로 영상 속 같은 인물이 나오는 구간(타임코드) 찾기

흐름 (색인과 검색을 분리해서 5시간 이상 영상도 한 번만 처리하면 됨)
  1) 색인(index) : 영상을 초당 1~2장 뽑아 → 얼굴 검출 + 512차원 얼굴 벡터(ArcFace)
                   → 영상마다 <video_id>.npz + <video_id>.json 으로 저장
  2) 검색(search): 인물 사진 → 얼굴 벡터 → 저장된 벡터와 코사인 유사도
                   → 임계값 이상인 시점을 이어 붙여 '시작~끝' 구간으로 돌려줌
  3) 평가(eval)  : 사람이 먼저 적어 둔 정답 구간과 비교
                   → 상위 5개 안 정답 비율, 타임코드 오차(초), 임계값별 비교, 1시간당 처리 시간

사용 모델: insightface buffalo_l (RetinaFace 검출 + ArcFace R100 인식, 512-d)

[자료 이용 원칙]
  - 인물 검색은 공인의 공개 영상(KTV·정부 공개 영상, 국회 영상회의록) 또는 동의한 조원만.
  - KTV 나누리 자료는 대부분 공공누리 제2유형(출처표시 + 상업적 이용금지).
    과제·발표에서 출처(KTV 나누리)를 밝히고 상업적으로 쓰지 않음.
  - 검색 결과는 초벌. 방송에 쓸 장면은 사람이 원본을 열어 확인함.
"""
from __future__ import annotations

import csv
import glob
import json
import os
import shutil
import subprocess
import time
from dataclasses import asdict, dataclass, field
from typing import Iterable, Optional

import cv2
import numpy as np

VERSION = "2026-12-04 배경 얼굴 구분판"

KTV_SOURCE_NOTE = "출처: KTV 나누리 (공공누리 제2유형: 출처표시·상업적 이용금지)"
ASSEMBLY_SOURCE_NOTE = "출처: 국회 영상회의록 (국회사무처 공개)"

# ---------------------------------------------------------------------------
# 0. 타임코드 유틸
# ---------------------------------------------------------------------------

def sec_to_tc(sec: float, style: str = "mm:ss") -> str:
    """초 → 타임코드 문자열.
    style="mm:ss"    : 75:12 처럼 분이 60을 넘어도 그대로 (팀 공통 포맷)
    style="hh:mm:ss" : 01:15:12
    """
    sec = max(0, int(round(sec)))
    if style == "hh:mm:ss":
        h, rem = divmod(sec, 3600)
        m, s = divmod(rem, 60)
        return f"{h:02d}:{m:02d}:{s:02d}"
    m, s = divmod(sec, 60)
    return f"{m:02d}:{s:02d}"


def tc_to_sec(tc: str) -> float:
    """'mm:ss' / 'hh:mm:ss' / '123.4'(초) → 초(float). 정답지 입력용."""
    tc = str(tc).strip()
    if ":" not in tc:
        return float(tc)
    parts = [float(p) for p in tc.split(":")]
    sec = 0.0
    for p in parts:
        sec = sec * 60 + p
    return sec


# ---------------------------------------------------------------------------
# 1. 모델 준비
# ---------------------------------------------------------------------------

def load_face_app(use_gpu: bool = True, det_size: int = 640, det_thresh: float = 0.5):
    """insightface FaceAnalysis 준비. 검출 + 인식 모듈만 불러와서 속도를 아낌."""
    import warnings
    warnings.filterwarnings("ignore", category=FutureWarning)   # insightface 내부 경고 숨김
    from insightface.app import FaceAnalysis
    import onnxruntime as ort

    providers = ["CPUExecutionProvider"]
    if use_gpu and "CUDAExecutionProvider" in ort.get_available_providers():
        providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
    app = FaceAnalysis(name="buffalo_l",
                       allowed_modules=["detection", "recognition"],
                       providers=providers)
    app.prepare(ctx_id=0 if providers[0].startswith("CUDA") else -1,
                det_thresh=det_thresh, det_size=(det_size, det_size))
    # 실제로 어떤 장치에서 도는지 확인 (CUDA 초기화에 실패하면 조용히 CPU로 떨어지므로)
    try:
        actual = app.models["detection"].session.get_providers()[0]
    except Exception:  # noqa: BLE001
        actual = providers[0]
    app.device = "GPU" if actual.startswith("CUDA") else "CPU"
    print(f"[모델] buffalo_l 준비 완료 · 실행 장치: {app.device} ({actual}) · 사용 가능: {ort.get_available_providers()}")
    if app.device == "CPU" and use_gpu:
        print("  ⚠️ GPU를 못 쓰고 CPU로 실행 중. 색인이 10배 이상 느림 → 런타임 유형(T4 GPU)과 onnxruntime-gpu 설치를 확인")
    return app


# ---------------------------------------------------------------------------
# 2. 질의(인물 사진) → 얼굴 벡터
# ---------------------------------------------------------------------------

def _read_image(path: str) -> np.ndarray:
    # 한글 경로도 읽히도록 imdecode 사용
    data = np.fromfile(path, dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise FileNotFoundError(f"이미지를 읽을 수 없음: {path}")
    return img


def embed_query(app, image_paths: Iterable[str] | str) -> np.ndarray:
    """인물 사진 1장 이상 → 정규화된 512-d 벡터 하나.
    사진에 얼굴이 여러 개면 가장 큰 얼굴을 씀. 여러 장이면 평균 후 다시 정규화
    (정면·측면 사진을 섞으면 검색이 더 안정적임)."""
    if isinstance(image_paths, str):
        image_paths = [image_paths]
    vecs = []
    for p in image_paths:
        faces = app.get(_read_image(p))
        if not faces:
            print(f"[경고] 얼굴을 찾지 못함: {p}")
            continue
        f = max(faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]))
        vecs.append(f.normed_embedding.astype(np.float32))
    if not vecs:
        raise ValueError("질의 사진에서 얼굴을 하나도 찾지 못했음")
    v = np.mean(vecs, axis=0)
    return v / np.linalg.norm(v)


# ---------------------------------------------------------------------------
# 3. 색인: 영상 → 얼굴 벡터 파일
# ---------------------------------------------------------------------------

@dataclass
class IndexConfig:
    sample_fps: float = 1.0      # 초당 몇 장 볼지 (1~2 권장)
    min_face: int = 32           # 이보다 작은 얼굴(px, 짧은 변)은 버림: 군중 속 작은 얼굴은 오탐이 많음
    min_det_score: float = 0.6   # 검출 신뢰도 하한
    max_width: int = 1280        # 큰 영상은 줄여서 처리 (속도)


def probe_video(path: str) -> dict:
    """ffprobe로 코덱·해상도·fps·길이 확인 (ffprobe가 없으면 OpenCV로)."""
    info = {"codec": None, "width": 0, "height": 0, "fps": 0.0, "duration": 0.0}
    if shutil.which("ffprobe"):
        r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=codec_name,width,height,avg_frame_rate:format=duration",
                            "-of", "json", path], capture_output=True, text=True)
        try:
            j = json.loads(r.stdout)
            st = j["streams"][0]
            num, den = (st.get("avg_frame_rate") or "0/1").split("/")
            info.update(codec=st.get("codec_name"), width=int(st["width"]), height=int(st["height"]),
                        fps=float(num) / float(den) if float(den) else 0.0,
                        duration=float(j.get("format", {}).get("duration") or 0))
        except (KeyError, IndexError, ValueError, json.JSONDecodeError):
            pass
    if not info["width"]:
        cap = cv2.VideoCapture(path)
        if cap.isOpened():
            fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
            n = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
            info.update(width=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), height=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)),
                        fps=fps, duration=n / fps if n > 0 else 0.0)
        cap.release()
    info["fps"] = info["fps"] or 30.0
    return info


_DAV1D = None


def _has_dav1d() -> bool:
    global _DAV1D
    if _DAV1D is None:
        r = subprocess.run(["ffmpeg", "-hide_banner", "-decoders"], capture_output=True, text=True)
        _DAV1D = "libdav1d" in r.stdout
    return _DAV1D


def _iter_frames_ffmpeg(path, sample_fps, max_width, info):
    """ffmpeg이 영상을 풀면서 초당 sample_fps 장만 골라, 줄인 크기로 바로 넘겨 줌.
    영상을 다시 인코딩하거나 파일로 쓰지 않으므로 빠르고, AV1/VP9 등 OpenCV가 못 읽는 코덱도 읽음."""
    w, h = info["width"], info["height"]
    if not w or not h:
        return
    ow = min(w, max_width) // 2 * 2
    oh = int(round(h * ow / w / 2)) * 2
    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-threads", "0"]
    if info.get("codec") == "av1" and _has_dav1d():
        cmd += ["-c:v", "libdav1d"]          # 빠른 AV1 디코더
    cmd += ["-i", path, "-an", "-sn", "-vf", f"fps={sample_fps},scale={ow}:{oh}",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=ow * oh * 3 * 4)
    size, k = ow * oh * 3, 0
    try:
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            yield k / sample_fps, np.frombuffer(buf, np.uint8).reshape(oh, ow, 3), ow / w
            k += 1
    finally:
        proc.stdout.close()
        proc.kill()
        proc.wait()


def _iter_frames_opencv(path, sample_fps, max_width, info):
    """ffmpeg이 없을 때 쓰는 예비 방법."""
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or info["fps"]
    step = max(1, int(round(fps / sample_fps)))
    idx = -1
    while cap.grab():
        idx += 1
        if idx % step:
            continue
        ok, frame = cap.retrieve()
        if not ok or frame is None:
            continue
        scale = 1.0
        if frame.shape[1] > max_width:
            scale = max_width / frame.shape[1]
            frame = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        yield idx / fps, frame, scale
    cap.release()


def index_video(app, video_path: str, index_dir: str, video_id: Optional[str] = None,
                source: str = "", cfg: IndexConfig = IndexConfig(),
                overwrite: bool = False, log_every_sec: int = 300,
                progress_cb=None) -> dict:
    """progress_cb(비율 0~1, 메시지) 를 넘기면 웹 화면 진행 막대에 표시됨.
    영상 하나를 색인해서 index_dir/<video_id>.npz, .json 으로 저장.
    이미 있으면 건너뜀(overwrite=True면 다시 함). 처리 시간도 기록 → 1시간당 처리 시간 계산에 사용."""
    os.makedirs(index_dir, exist_ok=True)
    video_id = video_id or os.path.splitext(os.path.basename(video_path))[0]
    npz_path = os.path.join(index_dir, f"{video_id}.npz")
    meta_path = os.path.join(index_dir, f"{video_id}.json")
    if os.path.exists(npz_path) and os.path.exists(meta_path) and not overwrite:
        with open(meta_path, encoding="utf-8") as f:
            old = json.load(f)
        if old.get("n_sampled_frames", 0) > 0:      # 지난번에 프레임을 하나도 못 읽은 색인은 다시 함
            print(f"[색인] 이미 있음 → 건너뜀: {video_id}")
            return old
        print(f"[색인] 지난 색인이 비어 있어 다시 함: {video_id}")

    info = probe_video(video_path)
    fps, duration = info["fps"], info["duration"]

    embs, times, bboxes, scores = [], [], [], []
    n_sampled = 0
    t0 = time.time()
    next_log = log_every_sec
    reader = "ffmpeg" if shutil.which("ffmpeg") else "opencv"
    for attempt in ([reader, "opencv"] if reader == "ffmpeg" else ["opencv"]):
        frames = (_iter_frames_ffmpeg if attempt == "ffmpeg" else _iter_frames_opencv)(
            video_path, cfg.sample_fps, cfg.max_width, info)
        for t, frame, scale in frames:
            n_sampled += 1
            if progress_cb is not None and duration and n_sampled % 10 == 0:
                progress_cb(min(1.0, t / duration),
                            f"{video_id}: {sec_to_tc(t)} / {sec_to_tc(duration)} · 얼굴 {len(embs)}개")
            for face in app.get(frame):
                x1, y1, x2, y2 = face.bbox
                if min(x2 - x1, y2 - y1) < cfg.min_face or face.det_score < cfg.min_det_score:
                    continue
                embs.append(face.normed_embedding.astype(np.float16))  # float16으로 저장 용량 절반
                times.append(t)
                bboxes.append((np.array([x1, y1, x2, y2]) / scale).astype(np.float32))  # 원본 좌표로
                scores.append(float(face.det_score))
            if t >= next_log:
                el = time.time() - t0
                print(f"  {video_id}: {sec_to_tc(t, 'hh:mm:ss')} 처리 · 얼굴 {len(embs)}개 · 경과 {el:.0f}s")
                next_log += log_every_sec
        if n_sampled:
            reader = attempt
            break
        print(f"[색인] {attempt}로 프레임을 읽지 못함 → 다른 방법으로 재시도")
    if n_sampled == 0:
        raise IOError(f"영상 프레임을 하나도 읽지 못함(코덱/파일 손상 의심): {video_path}")
    if not duration:
        duration = n_sampled / cfg.sample_fps
    elapsed = time.time() - t0

    np.savez_compressed(
        npz_path,
        emb=np.array(embs, dtype=np.float16).reshape(-1, 512),
        t=np.array(times, dtype=np.float32),
        bbox=np.array(bboxes, dtype=np.float32).reshape(-1, 4),
        det=np.array(scores, dtype=np.float32),
    )
    meta = {
        "video_id": video_id,
        "video_path": video_path,
        "source": source,
        "fps": fps,
        "duration_sec": duration,
        "sample_fps": cfg.sample_fps,
        "n_sampled_frames": n_sampled,
        "n_faces": len(embs),
        "index_sec": elapsed,
        # 영상 1시간을 색인하는 데 걸리는 시간(분). 발표용 핵심 숫자
        "index_min_per_video_hour": (elapsed / 60) / (duration / 3600) if duration else None,
        "config": asdict(cfg),
        "model": "insightface buffalo_l (ArcFace, 512-d)",
        "reader": reader,
        "codec": info.get("codec"),
    }
    if not embs:
        meta["warning"] = "얼굴을 하나도 찾지 못함 (얼굴이 너무 작거나 화면에 사람이 없음)"
        print(f"[경고] {video_id}: {meta['warning']}")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    print(f"[색인] 완료 {video_id}: 길이 {sec_to_tc(duration, 'hh:mm:ss')}, 얼굴 {len(embs)}개, "
          f"{elapsed:.0f}s 소요 (영상 1시간당 {meta['index_min_per_video_hour'] or 0:.1f}분)")
    return meta


def index_folder(app, video_dir: str, index_dir: str, source: str = "",
                 cfg: IndexConfig = IndexConfig(),
                 exts=(".mp4", ".mkv", ".mov", ".avi", ".webm", ".ts")) -> list[dict]:
    """폴더 안 영상 전부 색인. 중간에 끊겨도 다시 돌리면 끝난 영상은 건너뜀."""
    if not os.path.isdir(video_dir):
        print(f"[경고] 영상 폴더가 없음: {video_dir}")
        return []
    all_files = sorted(glob.glob(os.path.join(video_dir, "**", "*"), recursive=True))
    paths = [p for p in all_files if os.path.isfile(p) and p.lower().endswith(exts)]
    print(f"[색인] {video_dir} → 영상 {len(paths)}개")
    if not paths:
        others = [os.path.relpath(p, video_dir) for p in all_files if os.path.isfile(p)]
        if others:
            print(f"  ⚠️ 지원 확장자{exts}가 아닌 파일만 있음: {others[:10]}")
        else:
            print("  ⚠️ 폴더가 비어 있음. 드라이브의 이 폴더에 영상을 올렸는지 확인하세요 "
                  "(업로드 직후엔 드라이브 동기화에 몇 분 걸릴 수 있음).")
    return [index_video(app, p, index_dir, source=source, cfg=cfg) for p in paths]


def check_setup(base: str, video_subdirs=("videos/ktv", "videos/assembly"),
                exts=(".mp4", ".mkv", ".mov", ".avi", ".webm", ".ts")):
    """작업 폴더 점검: 영상·색인·질의 사진이 제대로 들어 있는지 한눈에 출력."""
    print(f"[점검] 작업 폴더: {base}  ({'있음' if os.path.isdir(base) else '없음!'})")
    for sub in video_subdirs:
        d = os.path.join(base, sub)
        files = [p for p in glob.glob(os.path.join(d, "**", "*"), recursive=True) if os.path.isfile(p)]
        vids = [p for p in files if p.lower().endswith(exts)]
        size = sum(os.path.getsize(p) for p in vids) / 1e9
        print(f"  {sub:18s} 영상 {len(vids)}개 ({size:.2f} GB)" +
              (f" · 영상 아닌 파일 {len(files) - len(vids)}개" if len(files) > len(vids) else ""))
        for p in vids[:5]:
            print(f"      - {os.path.relpath(p, d)}")
    idx = glob.glob(os.path.join(base, "index", "*.json"))
    print(f"  {'index':18s} 색인된 영상 {len(idx)}개")
    q = [p for p in glob.glob(os.path.join(base, "queries", "*"))]
    print(f"  {'queries':18s} 질의 {len(q)}개")


# ---------------------------------------------------------------------------
# 4. 색인 불러오기
# ---------------------------------------------------------------------------

@dataclass
class FaceIndex:
    emb: np.ndarray          # (N, 512) float32, 정규화됨
    t: np.ndarray            # (N,) 초
    vid: np.ndarray          # (N,) 영상 번호(int) → videos[vid]
    bbox: np.ndarray         # (N, 4)
    videos: list[dict] = field(default_factory=list)   # 영상별 meta
    faiss_index: object = None

    @property
    def total_hours(self) -> float:
        return sum(v["duration_sec"] for v in self.videos) / 3600


def load_index(index_dir: str, use_faiss: bool = False) -> FaceIndex:
    """index_dir 안의 모든 영상 색인을 하나로 합침.
    얼굴 벡터 수가 수백만 개를 넘지 않으면 numpy 행렬곱으로 충분히 빠름(5시간 1fps ≈ 수만 개).
    use_faiss=True 면 FAISS 내적 색인을 만들어 둠(더 큰 아카이브용)."""
    embs, ts, vids, bbs, metas = [], [], [], [], []
    for i, meta_path in enumerate(sorted(glob.glob(os.path.join(index_dir, "*.json")))):
        with open(meta_path, encoding="utf-8") as f:
            meta = json.load(f)
        d = np.load(meta_path[:-5] + ".npz")
        metas.append(meta)
        embs.append(d["emb"].astype(np.float32))
        ts.append(d["t"])
        vids.append(np.full(len(d["t"]), len(metas) - 1, dtype=np.int32))
        bbs.append(d["bbox"])
    if not metas:
        raise FileNotFoundError(
            f"색인이 없음: {index_dir}\n"
            "  → 먼저 '2. 색인' 셀(index_folder)을 실행했는지 확인하세요.\n"
            "  → 색인 셀에서 '영상 0개'가 나왔다면 videos/ktv, videos/assembly 폴더에 "
            ".mp4 등 영상 파일이 있는지 확인하세요. (ps.check_setup(BASE) 로 점검 가능)")
    emb = np.concatenate(embs) if embs else np.zeros((0, 512), np.float32)
    emb /= np.linalg.norm(emb, axis=1, keepdims=True).clip(1e-6)   # float16 저장 오차 보정
    idx = FaceIndex(emb=emb, t=np.concatenate(ts), vid=np.concatenate(vids),
                    bbox=np.concatenate(bbs), videos=metas)
    if use_faiss:
        import faiss
        fi = faiss.IndexFlatIP(512)
        fi.add(idx.emb)
        idx.faiss_index = fi
    print(f"[색인] 영상 {len(metas)}개 · 총 {idx.total_hours:.2f}시간 · 얼굴 벡터 {len(emb):,}개")
    return idx


# ---------------------------------------------------------------------------
# 5. 검색: 유사도 → 구간 병합
# ---------------------------------------------------------------------------

@dataclass
class SearchConfig:
    threshold: float = 0.45   # 코사인 유사도 임계값 (0.4~0.5에서 조정)
    max_gap: float = 3.0      # 이 초 이하로 끊긴 건 같은 구간으로 이어 붙임 (고개 돌림·컷 보정)
    min_hits: int = 1         # 구간 안 최소 검출 수 (2로 올리면 한 장짜리 오탐이 줄어듦)
    pad: float = 0.0          # 구간 앞뒤로 덧붙일 여유(초)
    # ── 정지 화면(배경 사진·그래픽) 속 얼굴 처리 ──
    # 스튜디오 뒤 화면에 걸린 사진처럼 '움직이지 않는 얼굴'은 실제 출연이 아님.
    # 같은 얼굴을 1초 간격으로 이어 보았을 때 위치가 거의 그대로이고(흔들림 ≤ static_jitter)
    # 얼굴 벡터도 거의 같으면(연속 유사도 ≥ static_cos) 정지 화면으로 봄.
    # 실제 사람은 앉아 있어도 고개·표정이 조금씩 바뀌어 연속 유사도 0.82~0.93, 흔들림 0.05 안팎 (KTV 영상 실측).
    static_mode: str = "exclude"   # "exclude": 빼기 / "label": 구분만 표시 / "off": 판별 안 함
    static_cos: float = 0.95       # 연속 프레임 얼굴 벡터 유사도 중앙값이 이 이상이면 "표정 변화 없음" (작은 얼굴은 잡음 때문에 0.96~0.97)
    static_jitter: float = 0.02    # 얼굴 중심 이동량(얼굴 크기 대비) 중앙값이 이 이하이면 '위치 고정'


def frame_scores(index: FaceIndex, query: np.ndarray, threshold: float):
    """임계값 이상인 얼굴만 골라 (영상번호, 시각, 유사도, bbox) 반환. 같은 시각에 얼굴이 여럿이면 최댓값."""
    q = query.astype(np.float32).reshape(1, -1)
    if index.faiss_index is not None:
        lims, D, I = index.faiss_index.range_search(q, threshold)
        sel, sims = I[lims[0]:lims[1]], D[lims[0]:lims[1]]
    else:
        all_sims = index.emb @ q[0]
        sel = np.nonzero(all_sims >= threshold)[0]
        sims = all_sims[sel]
    best: dict[tuple[int, float], tuple[float, int]] = {}
    for i, s in zip(sel, sims):
        key = (int(index.vid[i]), float(index.t[i]))
        if key not in best or s > best[key][0]:
            best[key] = (float(s), int(i))
    return best


LIVE_KIND = "출연"
STATIC_KIND = "정지 화면(사진·그래픽)"


def _box_iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def build_tracks(index: FaceIndex, sel: np.ndarray, max_gap: float = 3.0, min_iou: float = 0.3) -> list[list[int]]:
    """찾은 얼굴들을 '같은 자리에서 이어지는 얼굴' 단위(트랙)로 묶음.
    다음 샘플(max_gap초 이내)에서 상자가 min_iou 이상 겹치면 같은 트랙."""
    tracks: list[list[int]] = []
    open_by_vid: dict[int, list[list[int]]] = {}
    for i in sorted(map(int, sel), key=lambda i: (int(index.vid[i]), float(index.t[i]))):
        v, t, b = int(index.vid[i]), float(index.t[i]), index.bbox[i]
        cands = open_by_vid.setdefault(v, [])
        cands[:] = [tr for tr in cands if t - float(index.t[tr[-1]]) <= max_gap + 1e-6]   # 끊긴 트랙 닫기
        best, best_iou = None, min_iou
        for tr in cands:
            j = tr[-1]
            if float(index.t[j]) >= t:          # 같은 프레임의 다른 얼굴과는 잇지 않음
                continue
            iou = _box_iou(b, index.bbox[j])
            if iou > best_iou:
                best, best_iou = tr, iou
        if best is None:
            best = [i]
            tracks.append(best)
            cands.append(best)
        else:
            best.append(i)
    return tracks


def track_motion(index: FaceIndex, tr: list[int]) -> dict:
    """트랙의 움직임 지표: 연속 얼굴 벡터 유사도(높을수록 표정·각도 변화 없음), 위치 흔들림(낮을수록 고정)."""
    E, B = index.emb[tr], index.bbox[tr]
    size = np.minimum(B[:, 2] - B[:, 0], B[:, 3] - B[:, 1]).clip(1)
    c = (B[:, :2] + B[:, 2:]) / 2
    if len(tr) < 2:
        return {"n": len(tr), "still": None, "jitter": None, "box": B[0], "emb": E[0]}
    cos = np.sum(E[:-1] * E[1:], axis=1)
    jit = np.linalg.norm(np.diff(c, axis=0), axis=1) / size[1:]
    mean = E.mean(0)
    return {"n": len(tr), "still": float(np.median(cos)), "jitter": float(np.median(jit)),
            "box": np.median(B, axis=0), "emb": mean / np.linalg.norm(mean)}


def classify_static(index: FaceIndex, sel: np.ndarray, cfg: "SearchConfig") -> dict[int, tuple[str, dict]]:
    """찾은 얼굴마다 '출연' / '정지 화면' 구분.
    1) 2장 이상 이어진 트랙: 위치 고정 + 표정 변화 없음 → 정지 화면
    2) 1장짜리: 같은 영상의 정지 화면 트랙과 같은 자리(IoU≥0.6)·같은 모습이면 정지 화면 (반복해서 걸리는 배경 사진)"""
    out: dict[int, tuple[str, dict]] = {}
    tracks = build_tracks(index, sel, cfg.max_gap)
    stats = [track_motion(index, tr) for tr in tracks]
    static_refs: dict[int, list[dict]] = {}
    for tr, st in zip(tracks, stats):
        is_static = (st["n"] >= 2 and st["still"] >= cfg.static_cos and st["jitter"] <= cfg.static_jitter)
        st["kind"] = STATIC_KIND if is_static else LIVE_KIND
        if is_static:
            static_refs.setdefault(int(index.vid[tr[0]]), []).append(st)
    for tr, st in zip(tracks, stats):
        if st["n"] == 1:
            for ref in static_refs.get(int(index.vid[tr[0]]), []):
                if _box_iou(st["box"], ref["box"]) >= 0.6 and float(st["emb"] @ ref["emb"]) >= cfg.static_cos - 0.02:
                    st["kind"] = STATIC_KIND
                    st["reason"] = "정지 화면 트랙과 같은 자리"
                    break
        for i in tr:
            out[i] = (st["kind"], st)
    return out


def merge_hits(times: np.ndarray, sims: np.ndarray, sample_period: float,
               cfg: SearchConfig) -> list[dict]:
    """정렬된 검출 시각들 → 구간 목록. 간격이 max_gap 이하면 이어 붙임.
    구간 끝 = 마지막 검출 시각 + 샘플 간격(그 장면이 다음 샘플 직전까지 이어졌다고 봄)."""
    segs = []
    if len(times) == 0:
        return segs
    order = np.argsort(times)
    times, sims = times[order], sims[order]
    start, last, bucket = times[0], times[0], [sims[0]]
    best_t, best_s = times[0], sims[0]

    def close():
        if len(bucket) >= cfg.min_hits:
            segs.append({
                "start_sec": max(0.0, float(start) - cfg.pad),
                "end_sec": float(last) + sample_period + cfg.pad,
                "score": float(max(bucket)),          # 구간 대표 점수 = 최대 유사도
                "mean_score": float(np.mean(bucket)),
                "n_hits": len(bucket),
                "best_sec": float(best_t),            # 가장 닮은 장면 (확인용 썸네일 위치)
            })

    for t, s in zip(times[1:], sims[1:]):
        if t - last <= cfg.max_gap + 1e-6:
            last = t
            bucket.append(s)
            if s > best_s:
                best_t, best_s = t, s
        else:
            close()
            start, last, bucket, best_t, best_s = t, t, [s], t, s
    close()
    return segs


def search(index: FaceIndex, query: np.ndarray, cfg: SearchConfig = SearchConfig(),
           top_k: Optional[int] = None, tc_style: str = "mm:ss", query_name: str = "") -> list[dict]:
    """인물 벡터로 전체 색인 검색 → 점수 높은 순 구간 목록.
    반환 형식은 텍스트 검색 조와 합치기 쉽도록 공통 열로 맞춤:
      video_id, start_sec, end_sec, start_tc, end_tc, score, modality, query, source"""
    sims = index.emb @ query.astype(np.float32)
    sel = np.nonzero(sims >= cfg.threshold)[0]
    if cfg.static_mode != "off" and len(sel):
        kinds = classify_static(index, sel, cfg)
    else:
        kinds = {int(i): (LIVE_KIND, {}) for i in sel}
    # (영상, 구분)별로 시각마다 가장 닮은 얼굴 하나씩 → 구간 병합
    groups: dict[tuple[int, str], dict[float, tuple[float, int]]] = {}
    for i in sel:
        i = int(i)
        key = (int(index.vid[i]), kinds[i][0])
        t, s_ = float(index.t[i]), float(sims[i])
        g = groups.setdefault(key, {})
        if t not in g or s_ > g[t][0]:
            g[t] = (s_, i)
    results = []
    for (v, kind), g in groups.items():
        if kind == STATIC_KIND and cfg.static_mode == "exclude":
            continue
        meta = index.videos[v]
        ts = np.array(sorted(g), dtype=np.float64)
        ss = np.array([g[t][0] for t in ts], dtype=np.float64)
        for seg in merge_hits(ts, ss, 1.0 / meta["sample_fps"], cfg):
            if meta.get("duration_sec", 0) > seg["start_sec"]:
                seg["end_sec"] = min(seg["end_sec"], meta["duration_sec"])
            # 구간 안 트랙들의 움직임 지표 (판단 근거로 같이 내보냄)
            ids = [g[t][1] for t in ts if seg["start_sec"] - 1e-6 <= t < seg["end_sec"] - 1e-6]
            st = [kinds[i][1] for i in ids if kinds[i][1].get("still") is not None]
            results.append({
                "video_id": meta["video_id"],
                **seg,
                "start_tc": sec_to_tc(seg["start_sec"], tc_style),
                "end_tc": sec_to_tc(seg["end_sec"], tc_style),
                "kind": kind,
                "still": round(float(np.median([x["still"] for x in st])), 3) if st else None,
                "jitter": round(float(np.median([x["jitter"] for x in st])), 3) if st else None,
                "modality": "face",
                "query": query_name,
                "source": meta.get("source", ""),
            })
    results.sort(key=lambda r: (-r["score"], -r["n_hits"]))
    for rank, r in enumerate(results, 1):
        r["rank"] = rank
    return results[:top_k] if top_k else results


def top_matches(index: FaceIndex, query: np.ndarray, k: int = 10, min_sep: float = 3.0) -> list[dict]:
    """[진단용] 임계값과 상관없이 가장 닮은 얼굴 상위 k개 (같은 영상에서 min_sep 초 이내 중복은 뺌).
    결과가 0개일 때 '최고 유사도가 얼마였는지' 보고 임계값을 정하는 데 씀."""
    if len(index.emb) == 0:
        return []
    sims = index.emb @ query.astype(np.float32)
    out = []
    for i in np.argsort(-sims):
        v, t = int(index.vid[i]), float(index.t[i])
        if any(o["_vid"] == v and abs(o["sec"] - t) < min_sep for o in out):
            continue
        out.append({"_vid": v, "_i": int(i), "video_id": index.videos[v]["video_id"], "sec": t,
                    "tc": sec_to_tc(t), "score": float(sims[i])})
        if len(out) >= k:
            break
    return out


def query_face_info(app, image_paths) -> list[dict]:
    """[진단용] 질의 사진마다 얼굴이 몇 개, 얼마나 크게, 얼마나 확실히 잡혔는지."""
    info = []
    for p in ([image_paths] if isinstance(image_paths, str) else image_paths):
        img = _read_image(p)
        faces = app.get(img)
        big = max(faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1])) if faces else None
        info.append({"file": os.path.basename(p), "image": f"{img.shape[1]}x{img.shape[0]}",
                     "n_faces": len(faces),
                     "face_px": int(min(big.bbox[2] - big.bbox[0], big.bbox[3] - big.bbox[1])) if big else 0,
                     "det_score": round(float(big.det_score), 3) if big else 0.0})
    return info


def print_results(results: list[dict], n: int = 10):
    if not results:
        print("(찾은 구간 없음: 임계값을 낮춰 보세요)")
        return
    for r in results[:n]:
        print(f"{r['rank']:>3}. [{r['video_id']}] {r['start_tc']} ~ {r['end_tc']}  "
              f"유사도 {r['score']:.3f} (평균 {r['mean_score']:.3f}, {r['n_hits']}회 검출)")
    srcs = sorted({r["source"] for r in results if r.get("source")})
    for s in srcs:
        print("   ※", s)


RESULT_FIELDS = ["rank", "query", "video_id", "start_tc", "end_tc", "start_sec", "end_sec",
                 "score", "mean_score", "n_hits", "best_sec", "kind", "still", "jitter", "modality", "source"]


def save_results(results: list[dict], path: str):
    """CSV(엑셀에서 열림, utf-8-sig) 또는 JSON 으로 저장."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    if path.endswith(".json"):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
    else:
        with open(path, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=RESULT_FIELDS, extrasaction="ignore")
            w.writeheader()
            for r in results:
                w.writerow({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()})
    print(f"[저장] {path}")


def save_thumbnails(index: FaceIndex, results: list[dict], out_dir: str, n: int = 10) -> list[str]:
    """구간마다 가장 닮은 장면을 잘라 저장 → 사람이 눈으로 확인 (사람의 자리)."""
    os.makedirs(out_dir, exist_ok=True)
    by_id = {v["video_id"]: v for v in index.videos}
    paths = []
    for r in results[:n]:
        meta = by_id[r["video_id"]]
        cap = cv2.VideoCapture(meta["video_path"])
        cap.set(cv2.CAP_PROP_POS_MSEC, r["best_sec"] * 1000)
        ok, frame = cap.read()
        cap.release()
        if not ok:
            continue
        label = f"#{r['rank']} {r['start_tc']}~{r['end_tc']} sim={r['score']:.2f}"
        cv2.putText(frame, label, (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 6)
        cv2.putText(frame, label, (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 255, 255), 2)
        p = os.path.join(out_dir, f"{r['rank']:02d}_{r['video_id']}_{int(r['best_sec'])}s.jpg")
        cv2.imwrite(p, frame)
        paths.append(p)
    return paths


# ---------------------------------------------------------------------------
# 6. 평가
# ---------------------------------------------------------------------------
# 정답지 CSV 형식 (사람이 먼저 작성, 시간은 mm:ss / hh:mm:ss / 초 모두 가능)
#   query_id,person,video_id,start,end
#   q01,한덕수,ktv_briefing_0312,01:20,02:45
#   q01,한덕수,ktv_briefing_0312,10:05,11:30
# 한 질의(query_id)에 정답 구간이 여러 줄일 수 있음.
# 질의 사진은 queries/<query_id>.jpg (또는 queries/<query_id>/ 폴더 안 여러 장)

def load_ground_truth(path: str) -> dict[str, list[dict]]:
    gt: dict[str, list[dict]] = {}
    with open(path, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            gt.setdefault(row["query_id"].strip(), []).append({
                "person": row.get("person", "").strip(),
                "video_id": row["video_id"].strip(),
                "start_sec": tc_to_sec(row["start"]),
                "end_sec": tc_to_sec(row["end"]),
            })
    return gt


def _overlap(a, b) -> float:
    return max(0.0, min(a["end_sec"], b["end_sec"]) - max(a["start_sec"], b["start_sec"]))


def _iou(a, b) -> float:
    inter = _overlap(a, b)
    union = (a["end_sec"] - a["start_sec"]) + (b["end_sec"] - b["start_sec"]) - inter
    return inter / union if union > 0 else 0.0


def evaluate_query(results: list[dict], gt_segs: list[dict], k: int = 5) -> dict:
    """질의 하나 평가.
    - hit@k     : 상위 k개 결과 중 정답 구간과 겹치는 것이 하나라도 있으면 1
    - precision : 결과 구간 중 정답과 겹치는 비율
    - recall    : 정답 구간 중 결과와 겹치는 비율
    - 타임코드 오차: 정답 구간마다 가장 많이 겹치는 결과 구간과의 |시작 차|, |끝 차| (초)"""
    def match(r, g):
        return r["video_id"] == g["video_id"] and _overlap(r, g) > 0

    hit_k = int(any(match(r, g) for r in results[:k] for g in gt_segs))
    tp_pred = sum(any(match(r, g) for g in gt_segs) for r in results)
    start_err, end_err, ious, found = [], [], [], 0
    for g in gt_segs:
        cands = [r for r in results if match(r, g)]
        if not cands:
            continue
        found += 1
        # 정답 구간 하나에 여러 결과 조각이 걸치면 합쳐서 본 '바깥 경계'로 오차를 잼
        s = min(r["start_sec"] for r in cands)
        e = max(r["end_sec"] for r in cands)
        start_err.append(abs(s - g["start_sec"]))
        end_err.append(abs(e - g["end_sec"]))
        ious.append(_iou({"start_sec": s, "end_sec": e}, g))
    return {
        f"hit@{k}": hit_k,
        "precision": tp_pred / len(results) if results else 0.0,
        "recall": found / len(gt_segs) if gt_segs else 0.0,
        "n_pred": len(results),
        "n_gt": len(gt_segs),
        "start_err": start_err,
        "end_err": end_err,
        "iou": ious,
    }


def evaluate(index: FaceIndex, query_embs: dict[str, np.ndarray], gt: dict[str, list[dict]],
             cfg: SearchConfig = SearchConfig(), k: int = 5, verbose: bool = True) -> dict:
    """전체 질의 평가 → 요약 숫자 + 질의별 표."""
    rows, all_s, all_e, all_iou = [], [], [], []
    t0 = time.time()
    for qid, segs in gt.items():
        if qid not in query_embs:
            print(f"[경고] 질의 사진 없음: {qid}")
            continue
        res = search(index, query_embs[qid], cfg, query_name=qid)
        m = evaluate_query(res, segs, k)
        all_s += m["start_err"]; all_e += m["end_err"]; all_iou += m["iou"]
        rows.append({"query_id": qid, "person": segs[0]["person"], f"hit@{k}": m[f"hit@{k}"],
                     "precision": m["precision"], "recall": m["recall"],
                     "n_pred": m["n_pred"], "n_gt": m["n_gt"],
                     "start_err_mean": float(np.mean(m["start_err"])) if m["start_err"] else None,
                     "end_err_mean": float(np.mean(m["end_err"])) if m["end_err"] else None})
    search_sec = time.time() - t0
    n = len(rows) or 1
    idx_sec = sum(v["index_sec"] for v in index.videos)
    summary = {
        "threshold": cfg.threshold, "max_gap": cfg.max_gap, "min_hits": cfg.min_hits,
        "n_queries": len(rows),
        f"top{k}_hit_rate": sum(r[f"hit@{k}"] for r in rows) / n,
        "precision": float(np.mean([r["precision"] for r in rows])) if rows else 0.0,
        "recall": float(np.mean([r["recall"] for r in rows])) if rows else 0.0,
        "start_err_mean_sec": float(np.mean(all_s)) if all_s else None,
        "end_err_mean_sec": float(np.mean(all_e)) if all_e else None,
        "start_err_median_sec": float(np.median(all_s)) if all_s else None,
        "end_err_median_sec": float(np.median(all_e)) if all_e else None,
        "mean_iou": float(np.mean(all_iou)) if all_iou else None,
        "index_min_per_video_hour": (idx_sec / 60) / index.total_hours if index.total_hours else None,
        "search_sec_per_query": search_sec / n,
    }
    if verbose:
        _print_summary(summary, k)
    return {"summary": summary, "per_query": rows}


def _fmt(v, nd=2):
    return "-" if v is None else (f"{v:.{nd}f}" if isinstance(v, float) else str(v))


def _print_summary(s: dict, k: int):
    print(f"── 평가 (임계값 {s['threshold']}, 이어붙임 {s['max_gap']}s, 최소검출 {s['min_hits']}) ──")
    print(f"  질의 {s['n_queries']}개 · 상위 {k}개 안 정답 비율 {s[f'top{k}_hit_rate']:.1%}")
    print(f"  정밀도 {s['precision']:.1%} · 재현율 {s['recall']:.1%} · 평균 IoU {_fmt(s['mean_iou'])}")
    print(f"  타임코드 오차(초) 시작 평균 {_fmt(s['start_err_mean_sec'])} / 중앙값 {_fmt(s['start_err_median_sec'])}"
          f" · 끝 평균 {_fmt(s['end_err_mean_sec'])} / 중앙값 {_fmt(s['end_err_median_sec'])}")
    print(f"  색인 {_fmt(s['index_min_per_video_hour'], 1)}분/영상 1시간 · 검색 {s['search_sec_per_query']*1000:.0f}ms/질의")


def threshold_sweep(index: FaceIndex, query_embs: dict[str, np.ndarray], gt: dict[str, list[dict]],
                    thresholds=(0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60),
                    base: SearchConfig = SearchConfig(), k: int = 5) -> list[dict]:
    """임계값별 비교표 (발표용). 낮추면 재현율↑ 오탐↑, 올리면 정밀도↑ 놓침↑."""
    table = []
    for th in thresholds:
        cfg = SearchConfig(threshold=th, max_gap=base.max_gap, min_hits=base.min_hits, pad=base.pad,
                           static_mode=base.static_mode, static_cos=base.static_cos, static_jitter=base.static_jitter)
        table.append(evaluate(index, query_embs, gt, cfg, k, verbose=False)["summary"])
    print(f"{'임계값':>6} | {'top'+str(k):>6} | {'정밀도':>6} | {'재현율':>6} | {'시작오차':>7} | {'끝오차':>7} | {'IoU':>5}")
    for s in table:
        print(f"{s['threshold']:>8.2f} | {s[f'top{k}_hit_rate']:>7.1%} | {s['precision']:>8.1%} | "
              f"{s['recall']:>8.1%} | {_fmt(s['start_err_mean_sec']):>9} | {_fmt(s['end_err_mean_sec']):>8} | "
              f"{_fmt(s['mean_iou']):>5}")
    return table


def load_query_embeddings(app, query_dir: str) -> dict[str, np.ndarray]:
    """queries/<query_id>.jpg 또는 queries/<query_id>/*.jpg → {query_id: 벡터}"""
    out = {}
    img_ext = (".jpg", ".jpeg", ".png", ".webp", ".bmp")
    for p in sorted(glob.glob(os.path.join(query_dir, "*"))):
        name = os.path.splitext(os.path.basename(p))[0]
        if os.path.isdir(p):
            imgs = [q for q in sorted(glob.glob(os.path.join(p, "*"))) if q.lower().endswith(img_ext)]
            name = os.path.basename(p)
        elif p.lower().endswith(img_ext):
            imgs = [p]
        else:
            continue
        if imgs:
            try:
                out[name] = embed_query(app, imgs)
            except ValueError as e:
                print(f"[경고] {name}: {e}")
    print(f"[질의] 인물 {len(out)}명: {', '.join(out)}")
    return out


# ---------------------------------------------------------------------------
# 7. 명령줄 실행 (Colab 없이 로컬에서도)
#   python person_search.py index  --videos videos/ --index index/ --source "출처: KTV 나누리 ..."
#   python person_search.py search --index index/ --photo 인물.jpg --threshold 0.45
#   python person_search.py eval   --index index/ --queries queries/ --gt ground_truth.csv
# ---------------------------------------------------------------------------

def _main():
    import argparse
    ap = argparse.ArgumentParser(description="사진으로 영상 속 인물 구간 찾기")
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("index"); a.add_argument("--videos", required=True); a.add_argument("--index", required=True)
    a.add_argument("--source", default=""); a.add_argument("--fps", type=float, default=1.0)
    b = sub.add_parser("search"); b.add_argument("--index", required=True); b.add_argument("--photo", nargs="+", required=True)
    b.add_argument("--threshold", type=float, default=0.45); b.add_argument("--gap", type=float, default=3.0)
    b.add_argument("--min-hits", type=int, default=1); b.add_argument("--top", type=int, default=20)
    b.add_argument("--out", default="")
    c = sub.add_parser("eval"); c.add_argument("--index", required=True); c.add_argument("--queries", required=True)
    c.add_argument("--gt", required=True); c.add_argument("--threshold", type=float, default=0.45)
    c.add_argument("--gap", type=float, default=3.0); c.add_argument("--min-hits", type=int, default=1)
    c.add_argument("--sweep", action="store_true")
    for p in (a, b, c):
        p.add_argument("--cpu", action="store_true")
    for p in (b, c):
        p.add_argument("--static", choices=["exclude", "label", "off"], default="exclude",
                       help="정지 화면(배경 사진·그래픽) 속 얼굴: 빼기/구분 표시/판별 안 함")
    args = ap.parse_args()
    app = load_face_app(use_gpu=not args.cpu)
    if args.cmd == "index":
        index_folder(app, args.videos, args.index, source=args.source, cfg=IndexConfig(sample_fps=args.fps))
    elif args.cmd == "search":
        idx = load_index(args.index)
        res = search(idx, embed_query(app, args.photo),
                     SearchConfig(args.threshold, args.gap, args.min_hits, static_mode=args.static), top_k=args.top)
        print_results(res, args.top)
        if args.out:
            save_results(res, args.out)
    else:
        idx = load_index(args.index)
        qe = load_query_embeddings(app, args.queries)
        gt = load_ground_truth(args.gt)
        cfg = SearchConfig(args.threshold, args.gap, args.min_hits, static_mode=args.static)
        evaluate(idx, qe, gt, cfg)
        if args.sweep:
            threshold_sweep(idx, qe, gt, base=cfg)


if __name__ == "__main__":
    _main()
