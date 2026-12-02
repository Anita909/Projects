"""사용: python run_search.py <영상경로> <질의사진> <출력폴더> [출처문구]"""
import sys, os, json, time, cv2, numpy as np
sys.path.insert(0, '/mnt/project-files/person_search')
import person_search as ps
video, photo, out = sys.argv[1], sys.argv[2], sys.argv[3]
source = sys.argv[4] if len(sys.argv) > 4 else ps.KTV_SOURCE_NOTE
os.makedirs(out, exist_ok=True)
app = ps.load_face_app(use_gpu=False)
t0 = time.time()
meta = ps.index_video(app, video, os.path.join(out, 'index'), source=source, cfg=ps.IndexConfig(sample_fps=1.0, min_face=20, min_det_score=0.5),
                      progress_cb=lambda f, m: print(f'{f:5.1%} {m}', flush=True) if int(f*1000) % 50 == 0 else None)
idx = ps.load_index(os.path.join(out, 'index'))
q = ps.embed_query(app, photo)
print(json.dumps(ps.query_face_info(app, photo), ensure_ascii=False))
top = ps.top_matches(idx, q, k=15)
print('TOP:', [(t['tc'], round(t['score'], 3)) for t in top])
for th in (0.30, 0.35, 0.40, 0.45, 0.50):
    r = ps.search(idx, q, ps.SearchConfig(th, 3.0, 1))
    print(f'th={th}: {len(r)} segs', [(x['start_tc'], x['end_tc'], round(x['score'], 2)) for x in r[:12]])
json.dump({'meta': meta, 'top': [{k: v for k, v in t.items() if not k.startswith('_')} for t in top]},
          open(os.path.join(out, 'diag.json'), 'w'), ensure_ascii=False, indent=1)
print('total', round(time.time() - t0), 's')
