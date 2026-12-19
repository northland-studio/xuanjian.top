# -*- coding: utf-8 -*-
"""print.xuanjian.top —— 小说 TXT 转紧凑打印版 DOCX 的极简 Web 服务

入口 token 保护：访问 /?t=<TOKEN> 或登录框输入 token 后写入会话
核心转换逻辑来自 novel_core.build_docx（由 novel_to_docx_gui.py 抽取，无 tkinter 依赖）
"""
import os
import hmac
import time
import uuid
import shutil
import tempfile
from functools import wraps

from flask import (Flask, request, session, redirect, send_file, abort,
                   render_template_string, jsonify)

from novel_core import build_docx

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TMP_DIR = os.path.join(BASE_DIR, 'tmp')
os.makedirs(TMP_DIR, exist_ok=True)

ENTRY_TOKEN = os.environ.get('PRINT_TOKEN', '').strip()
MAX_UPLOAD = int(os.environ.get('PRINT_MAX_UPLOAD_MB', '20')) * 1024 * 1024

app = Flask(__name__)
app.secret_key = os.environ.get('PRINT_SECRET', 'change-me')
app.config['MAX_CONTENT_LENGTH'] = MAX_UPLOAD
app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
app.config['SESSION_COOKIE_HTTPONLY'] = True

PAGE = """<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>手印书 · 排版工坊</title>
<style>
  :root{--ink:#111;--sub:#8a8a8a;--line:#ececec;--bg:#fff}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);line-height:1.7;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    -webkit-font-smoothing:antialiased}
  .wrap{max-width:640px;margin:0 auto;padding:56px 22px 72px}
  h1{font-size:clamp(22px,5.5vw,28px);font-weight:600;letter-spacing:.02em;margin:0}
  .lead{margin:8px 0 0;font-size:14px;color:var(--sub)}
  .card{border:1px solid var(--line);border-radius:12px;padding:22px;margin-top:28px}
  .drop{border:1.5px dashed #d8d8d8;border-radius:10px;padding:34px 18px;text-align:center;
    color:var(--sub);cursor:pointer;transition:.15s;font-size:14px}
  .drop.hot{border-color:var(--ink);color:var(--ink);background:#fafafa}
  .drop b{color:var(--ink);font-weight:600}
  label{display:block;font-size:12px;letter-spacing:.06em;color:var(--sub);margin:18px 0 6px}
  input[type=text],input[type=number]{width:100%;padding:10px 12px;border:1px solid #e2e2e2;
    border-radius:8px;font-size:15px;font-family:inherit;background:#fff;color:var(--ink)}
  input:focus{outline:none;border-color:#bbb}
  .row{display:flex;gap:12px}
  .row>div{flex:1}
  details{margin-top:18px}
  summary{font-size:13px;color:var(--sub);cursor:pointer;outline:none}
  button{width:100%;margin-top:22px;padding:13px;border:0;border-radius:9px;background:var(--ink);
    color:#fff;font-size:15px;font-weight:600;letter-spacing:.04em;cursor:pointer;font-family:inherit}
  button:disabled{opacity:.45;cursor:default}
  .msg{margin-top:16px;font-size:13px;color:var(--sub);min-height:20px;word-break:break-all}
  .msg.err{color:#c0392b}
  a{color:var(--ink)}
  .foot{margin-top:36px;font-size:12px;color:var(--sub);text-align:center}
  @media(max-width:480px){.wrap{padding:40px 18px 56px}.card{padding:18px}}
</style></head><body>
<div class="wrap">
  {% if not ok %}
  <h1>手印书 · 排版工坊</h1>
  <p class="lead">输入入口口令以继续。</p>
  <form class="card" method="post" action="/login">
    <label>入口口令</label>
    <input type="password" name="t" autocomplete="off" autofocus>
    <button type="submit">进入</button>
    {% if err %}<div class="msg err">{{ err }}</div>{% endif %}
  </form>
  {% else %}
  <h1>手印书 · 排版工坊</h1>
  <p class="lead">TXT 上传 → 双栏紧凑打印版 DOCX → 直接下载。</p>
  <form class="card" id="f">
    <div class="drop" id="drop">
      <input type="file" id="file" accept=".txt,text/plain" hidden>
      点击选择 TXT，或把文件拖到这里<br><b id="fname">未选择文件</b>
    </div>
    <label>书名（可选，留空用文件名）</label>
    <input type="text" id="title" placeholder="例如：玄剑录">
    <details>
      <summary>高级选项（默认即可）</summary>
      <div class="row">
        <div><label>起始章</label><input type="number" id="start" min="0" placeholder="不限"></div>
        <div><label>结束章</label><input type="number" id="end" min="0" placeholder="不限"></div>
      </div>
      <div class="row">
        <div><label>栏数</label><input type="number" id="columns" value="2" min="1" max="3"></div>
        <div><label>正文字号 pt</label><input type="number" id="body_size" value="9" min="6" max="16" step="0.5"></div>
        <div><label>行距 pt</label><input type="number" id="line_pt" value="12" min="8" max="30" step="0.5"></div>
      </div>
    </details>
    <button type="submit" id="btn">生成 DOCX</button>
    <div class="msg" id="msg"></div>
  </form>
  <div class="foot">生成后浏览器会直接下载 · <a href="/logout">退出</a></div>
  {% endif %}
</div>
<script>
const drop=document.getElementById('drop'),file=document.getElementById('file');
if(drop){
  drop.addEventListener('click',()=>file.click());
  file.addEventListener('change',()=>{if(file.files[0])document.getElementById('fname').textContent=file.files[0].name;});
  ['dragenter','dragover'].forEach(e=>drop.addEventListener(e,ev=>{ev.preventDefault();drop.classList.add('hot');}));
  ['dragleave','drop'].forEach(e=>drop.addEventListener(e,ev=>{ev.preventDefault();drop.classList.remove('hot');}));
  drop.addEventListener('drop',ev=>{if(ev.dataTransfer.files[0]){file.files=ev.dataTransfer.files;document.getElementById('fname').textContent=ev.dataTransfer.files[0].name;}});
}
const f=document.getElementById('f');
if(f){
  f.addEventListener('submit',async ev=>{
    ev.preventDefault();
    const btn=document.getElementById('btn'),msg=document.getElementById('msg');
    if(!file.files[0]){msg.className='msg err';msg.textContent='先选一个 TXT 文件';return;}
    const fd=new FormData();
    fd.append('file',file.files[0]);
    fd.append('title',document.getElementById('title').value);
    fd.append('start',document.getElementById('start').value);
    fd.append('end',document.getElementById('end').value);
    fd.append('columns',document.getElementById('columns').value);
    fd.append('body_size',document.getElementById('body_size').value);
    fd.append('line_pt',document.getElementById('line_pt').value);
    btn.disabled=true;msg.className='msg';msg.textContent='正在生成…';
    try{
      const r=await fetch('/convert',{method:'POST',body:fd});
      if(!r.ok){const t=await r.text();throw new Error(t||('HTTP '+r.status));}
      const blob=await r.blob();
      const cd=r.headers.get('Content-Disposition')||'';
      let name='打印版.docx';
      const m=cd.match(/filename\\*=UTF-8''([^;]+)/)||cd.match(/filename="?([^";]+)"?/);
      if(m)name=decodeURIComponent(m[1]);
      const a=document.createElement('a');
      a.href=URL.createObjectURL(blob);a.download=name;a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),4000);
      msg.textContent='已生成：'+name;
    }catch(e){
      msg.className='msg err';msg.textContent='失败：'+e.message;
    }finally{btn.disabled=false;}
  });
}
</script>
</body></html>"""


_last_sweep = [0.0]


def maybe_sweep():
    now = time.time()
    if now - _last_sweep[0] > 600:
        _last_sweep[0] = now
        try:
            sweep()
        except Exception:
            pass


def authorized() -> bool:
    return bool(session.get('ok')) and bool(ENTRY_TOKEN)


@app.get('/')
def home():
    maybe_sweep()
    ok = authorized()
    if ok and request.args.get('t'):
        return redirect('/')
    return render_template_string(PAGE, ok=ok, err=None)


@app.post('/login')
def login():
    t = (request.form.get('t') or '').strip()
    if ENTRY_TOKEN and hmac.compare_digest(t, ENTRY_TOKEN):
        session['ok'] = True
        return redirect('/')
    time.sleep(0.6)
    return render_template_string(PAGE, ok=False, err='口令不正确'), 401


@app.get('/logout')
def logout():
    session.clear()
    return redirect('/')


def need_auth(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        if not authorized():
            abort(401)
        return fn(*a, **kw)
    return wrapper


@app.post('/convert')
@need_auth
def convert():
    maybe_sweep()
    up = request.files.get('file')
    if not up or not up.filename:
        return '缺少文件', 400
    if not up.filename.lower().endswith('.txt'):
        return '只接受 .txt 文件', 400

    def num(name, cast, default=None):
        raw = (request.form.get(name) or '').strip()
        if not raw:
            return default
        try:
            return cast(raw)
        except ValueError:
            return default

    title = (request.form.get('title') or '').strip()[:120]
    start = num('start', int)
    end = num('end', int)
    columns = max(1, min(3, num('columns', int, 2)))
    body_size = max(6.0, min(16.0, num('body_size', float, 9.0)))
    line_pt = max(8.0, min(30.0, num('line_pt', float, 12.0)))

    job = uuid.uuid4().hex[:12]
    work = os.path.join(TMP_DIR, job)
    os.makedirs(work, exist_ok=True)
    src = os.path.join(work, 'source.txt')
    out = os.path.join(work, 'out.docx')
    try:
        up.save(src)
        if os.path.getsize(src) == 0:
            return '文件为空', 400
        logs = []
        build_docx(src, out, book_title=title, start=start, end=end,
                   columns=columns, body_size=body_size, line_pt=line_pt,
                   log=lambda m: logs.append(str(m)))
        if not os.path.exists(out):
            return '生成失败：' + '; '.join(logs[-3:]), 500
        base = title or os.path.splitext(os.path.basename(up.filename))[0]
        name = (base[:80] or '打印版') + '·打印版.docx'
        resp = send_file(out, as_attachment=True, download_name=name,
                         mimetype='application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        app.logger.info('convert ok %s | %s', job, ' | '.join(logs[-4:]))
        resp.call_on_close(lambda: shutil.rmtree(work, ignore_errors=True))
        return resp
    except Exception as exc:
        shutil.rmtree(work, ignore_errors=True)
        return f'生成失败：{exc}', 500


@app.errorhandler(413)
def too_large(_e):
    return f'文件太大（上限 {MAX_UPLOAD // 1024 // 1024}MB）', 413


@app.get('/healthz')
def healthz():
    return jsonify(ok=True)


def sweep():
    """清理 1 小时前的临时目录"""
    now = time.time()
    for name in os.listdir(TMP_DIR):
        p = os.path.join(TMP_DIR, name)
        try:
            if os.path.isdir(p) and now - os.path.getmtime(p) > 3600:
                shutil.rmtree(p, ignore_errors=True)
        except OSError:
            pass


if __name__ == '__main__':
    sweep()
    app.run(host='127.0.0.1', port=int(os.environ.get('PRINT_PORT', '3913')))
