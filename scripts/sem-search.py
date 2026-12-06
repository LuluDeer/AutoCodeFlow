#!/usr/bin/env python3
"""中文需求 -> 代码位置 的本地语义检索（LM Studio + Qwen3-Embedding）。

用法:
  python3 scripts/sem-search.py build            # 重建索引（约 2 分钟，需 LM Studio server）
  python3 scripts/sem-search.py "任务超时怎么重试" --en "retry backoff timeout"
  python3 scripts/sem-search.py "中文描述" -k 5 --json

设计说明:
  切块来自 .codegraph/codegraph.db 的符号表（function/class/interface/method），
  大文件按 24 个符号分片，避免语义被稀释。
  索引侧不加指令，查询侧默认加 Qwen3-Embedding 官方推荐的检索指令；
  带上 --en 英文关键词时效果最好（实测 R@10 0.71 -> 0.86）。
"""
import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, ".codegraph", "codegraph.db")
OUT = os.path.join(ROOT, ".semindex")
API = os.environ.get("SEM_API", "http://127.0.0.1:1234/v1/embeddings")
MODEL = os.environ.get("SEM_MODEL", "text-embedding-qwen3-embedding-0.6b")
KINDS = ("function", "class", "interface", "method", "type_alias", "component")
SPLIT = 24
SCHEMA = 2  # 2: 代码符号 + md 文档；与旧索引不兼容，不匹配则全量重建
INSTRUCT = ("Instruct: Given a Chinese description of a code behavior, "
            "retrieve the source file that implements it\nQuery: ")


def need_numpy():
    try:
        import numpy  # noqa: F401
        return
    except ImportError:
        pass
    py = os.path.join(OUT, "venv", "bin", "python")
    if os.environ.get("SEM_BOOTSTRAPPED") == "1":
        sys.exit(f"[sem] {py} 里缺 numpy，手动装一次：\n"
                 f"  uv pip install --python {py} numpy")
    if not os.path.exists(os.path.join(OUT, "venv", "pyvenv.cfg")):
        print("[sem] 首次运行，创建隔离环境 .semindex/venv ...", file=sys.stderr)
        subprocess.run(["uv", "venv", os.path.join(OUT, "venv"),
                        "--python", "3.12", "--clear"], check=True)
        subprocess.run(["uv", "pip", "install", "--python", py, "numpy"], check=True)
    os.environ["SEM_BOOTSTRAPPED"] = "1"
    os.execv(py, [py] + sys.argv)


def embed(texts, batch=16):
    import urllib.error
    import urllib.request
    vecs = []
    for i in range(0, len(texts), batch):
        body = json.dumps({"model": MODEL, "input": texts[i:i + batch]}).encode()
        req = urllib.request.Request(API, data=body,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                vecs.extend([d["embedding"] for d in json.load(r)["data"]])
        except urllib.error.URLError as e:
            sys.exit(f"[sem] 连不上 {API}：{e}\n[sem] 先启动 LM Studio server：lms server start")
        if sys.stderr.isatty():
            print(f"\r[sem] embed {i + len(texts[i:i + batch])}/{len(texts)}",
                  end="", file=sys.stderr, flush=True)
    print(file=sys.stderr)
    return vecs


MANIFEST = os.path.join(OUT, "manifest.json")
EMB = os.path.join(OUT, "emb.npy")
CHUNKS = os.path.join(OUT, "chunks.jsonl")


def _mtime(p):
    return os.path.getmtime(p) if os.path.exists(p) else 0


def is_stale():
    """codegraph 的库比索引新 -> 需要刷新。WAL 模式下主库 mtime 不一定更新，连带看 -wal/-shm。"""
    if not os.path.exists(MANIFEST):
        return True
    m = _mtime(MANIFEST)
    return max(_mtime(DB), _mtime(DB + "-wal"), _mtime(DB + "-shm")) > m


def source_newer_count(cur_ver, cap=25):
    """有多少源文件比 codegraph 库还新 —— 说明 watcher 没把改动同步进库。

    只 stat 不比内容，3677 个文件约 50~150ms，够便宜。容差 2s 容忍 sync 边缘抖动。
    """
    db_t = _mtime(DB) + 2
    n = 0
    for p in cur_ver:
        try:
            if os.path.getmtime(os.path.join(ROOT, p)) > db_t:
                n += 1
                if n >= cap:
                    break
        except OSError:
            pass
    return n


def _file_versions(cur):
    return {p: mv for p, mv in cur.execute(
        "select path, modified_at from files where path like '%.ts' "
        "or path like '%.tsx' or path like '%.py' or path like '%.mjs'")}


def _chunks_for(paths, by_file):
    out = []
    for fp in sorted(paths):
        syms = sorted(by_file.get(fp, []), key=lambda x: x[4] or 0)
        if not syms:
            continue
        parts = ([syms[i:i + SPLIT] for i in range(0, len(syms), SPLIT)]
                 if len(syms) > SPLIT else [syms])
        for pi, part in enumerate(parts):
            head = "\n".join(f"{k} {n} :: {s.strip()[:160]}" for k, n, s, d, _ in part)
            docs = " ".join(d.strip()[:200] for _, _, _, d, _ in part if d)
            seg = f" [段{pi + 1}/{len(parts)}]" if len(parts) > 1 else ""
            out.append({"path": fp, "kind": "code",
                        "text": f"文件 {fp}{seg}\n符号:\n{head}\n说明: {docs[:600]}"[:3000],
                        "n_sym": len(part)})
    return out


def _doc_versions():
    """git 跟踪的 md 文档 -> mtime(秒)。codegraph 不索引 md，版本只能靠文件系统。"""
    try:
        out = subprocess.run(["git", "-C", ROOT, "ls-files", "*.md"],
                             capture_output=True, text=True, check=True).stdout
        files = [p for p in out.split("\n") if p]
    except (subprocess.CalledProcessError, FileNotFoundError, OSError):
        files = []
        for dp, dirs, fns in os.walk(ROOT):
            dirs[:] = [d for d in dirs if d not in
                       ("node_modules", ".git", ".codegraph", ".semindex", "dist")]
            files += [os.path.relpath(os.path.join(dp, f), ROOT)
                      for f in fns if f.endswith(".md")]
    ver = {}
    for p in files:
        try:
            ver[p] = int(os.path.getmtime(os.path.join(ROOT, p)))
        except OSError:
            pass
    return ver


def _doc_chunks(rel, seg_len=1200, cap=40000):
    """md 按二级标题切节，超长节再按定长截断。带文件路径与章节标题提升召回。"""
    try:
        text = open(os.path.join(ROOT, rel), encoding="utf-8", errors="ignore").read()
    except OSError:
        return []
    text = text[:cap]
    out = []
    for bi, block in enumerate(re.split(r"(?m)^##\s+", text)):
        block = block.strip()
        if len(block) < 40:
            continue
        title = block.split("\n", 1)[0][:80] if bi else rel.rsplit("/", 1)[-1]
        for k in range(0, len(block), seg_len):
            seg = block[k:k + seg_len].strip()
            if len(seg) < 40:
                continue
            out.append({"path": rel, "kind": "doc", "n_sym": 0,
                        "text": f"文档 {rel} / {title}\n{seg}"[:3000]})
    return out


def build(incremental=True):
    import time
    import numpy as np

    if not os.path.exists(DB):
        sys.exit("[sem] 找不到 .codegraph/codegraph.db，先跑 codegraph init")
    os.makedirs(OUT, exist_ok=True)
    con = sqlite3.connect(DB)
    cur = con.cursor()
    code_ver = _file_versions(cur)
    doc_ver = _doc_versions()
    cur_ver = {**code_ver, **doc_ver}

    man = None
    if incremental and os.path.exists(MANIFEST) and os.path.exists(EMB):
        try:
            man = json.load(open(MANIFEST))
        except (OSError, ValueError):
            man = None
        if man and man.get("model") != MODEL:
            print(f"[sem] 模型从 {man.get('model')} 换成 {MODEL}，全量重建",
                  file=sys.stderr)
            man = None
        elif man and man.get("schema") != SCHEMA:
            print("[sem] 索引格式升级（含文档），全量重建", file=sys.stderr)
            man = None

    base_chunks, base_emb = [], None
    if man:
        old_chunks = [json.loads(l) for l in open(CHUNKS)]
        old_emb = np.load(EMB)
        old_ver = man.get("files", {})
        changed = {p for p, v in cur_ver.items() if old_ver.get(p) != v}
        removed = set(old_ver) - set(cur_ver)
        if not changed and not removed:
            return
        keep = [i for i, c in enumerate(old_chunks)
                if c["path"] not in changed and c["path"] not in removed]
        base_chunks = [old_chunks[i] for i in keep]
        base_emb = old_emb[keep]
        todo = changed
        print(f"[sem] 增量：变更 {len(changed)} 文件 / 删除 {len(removed)} 文件 / "
              f"复用 {len(keep)} 块", file=sys.stderr)
    else:
        todo = set(cur_ver)
        print(f"[sem] 全量：{len(todo)} 文件", file=sys.stderr)

    code_todo = {p for p in todo if p in code_ver}
    doc_todo = {p for p in todo if p in doc_ver}

    by_file = {}
    if code_todo:
        q = (f"select file_path,name,kind,signature,docstring,start_line from nodes "
             f"where kind in ({','.join('?' * len(KINDS))})")
        for fp, name, kind, sig, doc, sl in cur.execute(q, KINDS):
            if fp in code_todo:
                by_file.setdefault(fp, []).append((kind, name, sig or "", doc or "", sl))
    new_chunks = _chunks_for(code_todo, by_file)
    for rel in sorted(doc_todo):
        new_chunks.extend(_doc_chunks(rel))

    t = time.time()
    if new_chunks:
        new_emb = np.array(embed([c["text"] for c in new_chunks]), dtype=np.float32)
        print(f"[sem] 新增 {len(new_chunks)} 块 / {time.time() - t:.1f}s", file=sys.stderr)
    else:
        new_emb = np.zeros((0, base_emb.shape[1] if base_chunks else 1), np.float32)

    chunks = base_chunks + new_chunks
    parts = ([base_emb] if base_chunks else []) + ([new_emb] if new_chunks else [])
    emb = np.vstack(parts) if parts else np.zeros((0, 1), np.float32)
    if emb.shape[0] == 0:
        sys.exit("[sem] 没有可索引的内容")
    emb /= np.linalg.norm(emb, axis=1, keepdims=True) + 1e-9
    np.save(EMB, emb)
    with open(CHUNKS, "w") as f:
        for c in chunks:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")
    with open(MANIFEST, "w") as f:
        json.dump({"model": MODEL, "schema": SCHEMA, "dim": int(emb.shape[1]),
                   "built_at": time.time(), "files": cur_ver}, f)
    n_doc = sum(1 for c in chunks if c.get("kind") == "doc")
    print(f"[sem] 完成：{len(chunks)} 块（代码 {len(chunks) - n_doc} / 文档 {n_doc}）"
          f" / {emb.shape[1]} 维", file=sys.stderr)


def query(text, k=8, en=None, as_json=False, no_instruct=False, auto=True):
    import numpy as np

    if auto:
        build(incremental=True)          # 内部按 manifest 比对，无变化时不到 0.2s
        if os.path.exists(DB):
            con = sqlite3.connect(DB)
            n_new = source_newer_count(_file_versions(con.cursor()))
            if n_new:
                print(f"[sem] ⚠ 至少 {n_new} 个源文件比 codegraph 库新，结果可能滞后；"
                      f"先跑 make sem-sync", file=sys.stderr)
    if not os.path.exists(EMB):
        sys.exit("[sem] 还没有索引，先跑 python3 scripts/sem-search.py build")
    emb = np.load(EMB)
    chunks = [json.loads(l) for l in open(CHUNKS)]

    q = text if no_instruct else INSTRUCT + text
    if en:
        q = f"{q} {en}"
    qv = np.array(embed([q])[0], dtype=np.float32)
    qv /= np.linalg.norm(qv) + 1e-9
    scores = emb @ qv
    order = np.argsort(-scores)[:k]

    hits, seen = [], set()
    for i in order:
        p = chunks[i]["path"]
        if p in seen:
            continue
        seen.add(p)
        hits.append({"path": p, "kind": chunks[i].get("kind", "code"),
                     "score": round(float(scores[i]), 4),
                     "symbols": chunks[i]["n_sym"]})
    if as_json:
        print(json.dumps(hits, ensure_ascii=False, indent=1))
    else:
        for r, h in enumerate(hits, 1):
            tag = "" if h["kind"] == "code" else "   [文档]"
            print(f"{r:2d}. {h['score']:.4f}  {h['path']}{tag}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("text", nargs="*", help="中文需求描述；或 build")
    ap.add_argument("--en", help="英文关键词，命中率更高")
    ap.add_argument("-k", type=int, default=8)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--no-instruct", action="store_true")
    ap.add_argument("--no-auto", action="store_true", help="查询前不自动增量刷新")
    ap.add_argument("--full", action="store_true", help="build 时强制全量重建")
    a = ap.parse_args()

    need_numpy()
    if a.text and a.text[0] == "build":
        build(incremental=not a.full)
    elif a.text:
        query(" ".join(a.text), a.k, a.en, a.json, a.no_instruct,
              auto=not a.no_auto)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
