import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, uploadPressroomFile } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/UI';
import { formatDate, requireLogin } from '../utils';

const MAX_TITLE = 120;
const MAX_CONTENT = 20000;

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 投稿中心：向《玄剑周报》（北域出版工坊 / Northland Pressroom）投递素材。
 * 投稿不进 Wiki、不进知识库索引，也不对外公开；只有自己与管理员/出版客户端能读。
 */
export default function Submissions() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const fileInput = useRef(null);

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback((p = 1) => {
    setLoading(true);
    api.get(`/api/submissions/mine?page=${p}&limit=10`)
      .then((d) => {
        setItems((prev) => (p > 1 ? [...prev, ...(d.items || [])] : d.items || []));
        setTotal(d.total || 0);
        setPage(p);
      })
      .catch((e) => showToast(e.message || '读取投稿失败', 'error'))
      .finally(() => setLoading(false));
  }, [showToast]);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }
    load(1);
  }, [user, load]);

  const pickFiles = async (e) => {
    const list = Array.from(e.target.files || []);
    if (!list.length) return;
    if (files.length + list.length > 20) {
      showToast('一次最多 20 个文件', 'error');
      return;
    }
    setUploading(true);
    setProgress(0);
    try {
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        const uploaded = await uploadPressroomFile(file, (pct) => {
          setProgress(Math.round(((i + pct / 100) / list.length) * 100));
        });
        setFiles((prev) => [...prev, uploaded]);
      }
      showToast('素材已上传', 'success');
    } catch (err) {
      showToast(err.message || '上传失败', 'error');
    } finally {
      setUploading(false);
      setProgress(0);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const removeFile = (idx) => setFiles((prev) => prev.filter((_, i) => i !== idx));

  const resetForm = () => {
    setTitle('');
    setSummary('');
    setContent('');
    setTags('');
    setSourceUrl('');
    setFiles([]);
  };

  const submit = async () => {
    if (!title.trim()) { showToast('请填写标题', 'error'); return; }
    if (!content.trim()) { showToast('请填写正文', 'error'); return; }
    setSubmitting(true);
    try {
      await api.post('/api/submissions', {
        title: title.trim(),
        summary: summary.trim(),
        content,
        tags,
        sourceUrl: sourceUrl.trim(),
        files: files.map((f) => ({
          kind: f.kind,
          url: f.url,
          name: f.name,
          mimeType: f.mimeType,
          size: f.size
        }))
      });
      showToast('投稿已提交', 'success');
      resetForm();
      setShowForm(false);
      load(1);
    } catch (e) {
      showToast(e.message || '提交失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const withdraw = async (item) => {
    if (!confirm(`确定撤回投稿「${item.title}」吗？撤回后出版工坊将不再读取。`)) return;
    try {
      await api.delete(`/api/submissions/${item.id}`);
      showToast('已撤回', 'success');
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setTotal((t) => Math.max(0, t - 1));
    } catch (e) {
      showToast(e.message || '撤回失败', 'error');
    }
  };

  return (
    <div className="fade-in-up">
      <div className="page-banner" style={{ backgroundImage: 'linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.45)), url(/2.png?v=20260806)' }}>
        <div className="page-banner-content">
          <h1>投稿中心</h1>
          <p>把你的故事、截图与素材投给《玄剑周报》，由北域出版工坊整理成刊</p>
        </div>
      </div>

      <div className="card" style={{ padding: '14px 20px', marginBottom: 16, background: 'linear-gradient(135deg, rgba(0,74,173,0.06), rgba(0,102,204,0.04))' }}>
        <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.7 }}>
            投稿不会公开显示，也不会进入 Wiki 或知识库索引；仅你本人与出版工坊可见。
          </div>
          <button
            className="btn btn-primary"
            onClick={() => {
              if (!requireLogin(navigate, '请先登录后再投稿')) return;
              setShowForm((s) => !s);
            }}
          >
            {showForm ? '收起投稿表单' : '+ 我要投稿'}
          </button>
        </div>

        {showForm && (
          <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 16 }}>
            <div className="form-group">
              <label className="form-label">标题</label>
              <input
                className="form-input"
                value={title}
                maxLength={MAX_TITLE}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：紫雪城地铁二期通车记"
              />
            </div>
            <div className="form-group">
              <label className="form-label">一句话摘要（可选）</label>
              <input
                className="form-input"
                value={summary}
                maxLength={300}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="给编辑看的概要，会出现在素材列表里"
              />
            </div>
            <div className="form-group">
              <label className="form-label">正文</label>
              <textarea
                className="form-input"
                rows={10}
                value={content}
                maxLength={MAX_CONTENT}
                onChange={(e) => setContent(e.target.value)}
                placeholder="写清楚时间、地点、人物、经过；可以直接用 Markdown。"
              />
              <div style={{ textAlign: 'right', fontSize: 12, color: 'var(--text-secondary)' }}>{content.length} / {MAX_CONTENT}</div>
            </div>
            <div className="form-group">
              <label className="form-label">标签（用逗号分隔）</label>
              <input
                className="form-input"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="例如：建筑, 活动, 红石"
              />
            </div>
            <div className="form-group">
              <label className="form-label">来源链接（可选）</label>
              <input
                className="form-input"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>
            <div className="form-group">
              <label className="form-label">图片 / 附件（图片 ≤5MB，其它 ≤20MB，最多 20 个）</label>
              <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input ref={fileInput} type="file" multiple onChange={pickFiles} disabled={uploading} />
                {uploading && <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>上传中 {progress}%</span>}
              </div>
              {files.length > 0 && (
                <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
                  {files.map((f, i) => (
                    <div key={`${f.url}-${i}`} className="flex" style={{ gap: 10, alignItems: 'center', fontSize: 13 }}>
                      <span style={{ color: f.kind === 'image' ? 'var(--success)' : 'var(--primary)' }}>
                        {f.kind === 'image' ? '图片' : '附件'}
                      </span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name || f.url}</span>
                      <span style={{ color: 'var(--text-secondary)' }}>{formatBytes(f.size)}</span>
                      <button className="btn btn-secondary" style={{ padding: '2px 10px', fontSize: 12 }} onClick={() => removeFile(i)}>移除</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex" style={{ gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => { resetForm(); setShowForm(false); }} disabled={submitting}>取消</button>
              <button className="btn btn-primary" onClick={submit} disabled={submitting || uploading}>
                {submitting ? '提交中...' : '提交投稿'}
              </button>
            </div>
          </div>
        )}
      </div>

      {!user && (
        <div className="card" style={{ padding: 24, textAlign: 'center', color: 'var(--text-secondary)' }}>
          登录后可以查看并管理自己的投稿。
        </div>
      )}

      {user && (
        <div className="card" style={{ padding: '18px 20px' }}>
          <div className="flex" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>我的投稿</h3>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>共 {total} 条</span>
          </div>

          {loading && items.length === 0 && <div style={{ color: 'var(--text-secondary)', padding: 12 }}>加载中...</div>}
          {!loading && items.length === 0 && (
            <div style={{ color: 'var(--text-secondary)', padding: 12 }}>还没有投稿，点上面的「我要投稿」开始吧。</div>
          )}

          <div style={{ display: 'grid', gap: 12 }}>
            {items.map((it) => (
              <div key={it.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px' }}>
                <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 15 }}>{it.title}</strong>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>#{it.id} · {formatDate(it.createdAt)}</span>
                  {it.tags && <span style={{ fontSize: 12, color: 'var(--primary)' }}>{it.tags}</span>}
                  <span style={{ flex: 1 }} />
                  <button className="btn btn-secondary" style={{ padding: '2px 10px', fontSize: 12 }} onClick={() => withdraw(it)}>撤回</button>
                </div>
                {it.summary && <div style={{ marginTop: 6, fontSize: 13, color: 'var(--text-secondary)' }}>{it.summary}</div>}
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                  正文 {it.content ? it.content.length : 0} 字 · 附件 {it.files ? it.files.length : 0} 个
                  {it.sourceUrl ? ' · 含来源链接' : ''}
                </div>
              </div>
            ))}
          </div>

          {items.length < total && (
            <div style={{ textAlign: 'center', marginTop: 14 }}>
              <button className="btn btn-secondary" onClick={() => load(page + 1)} disabled={loading}>加载更多</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
