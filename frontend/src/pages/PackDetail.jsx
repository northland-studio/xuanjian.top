import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useToast } from '../components/UI';
import RagMarkdown from '../components/RagMarkdown';
import PackUploadModal from '../components/PackUploadModal';
import { formatDate, requireLogin } from '../utils';
import '../styles/packs.css';

const LOADER_LABELS = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  vanilla: '原版'
};

const STATUS_TEXT = {
  pending: '待审核',
  published: '已发布',
  rejected: '未通过',
  archived: '已下架'
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function initials(name) {
  const s = String(name || '玄').trim();
  return s ? s.slice(0, 1) : '玄';
}

function triggerDownload(url) {
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * 整合包详情：介绍 / 版本列表 / 截图，支持下载与追加版本
 */
export default function PackDetail() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [pack, setPack] = useState(null);
  const [versions, setVersions] = useState([]);
  const [canEdit, setCanEdit] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('about');
  const [downloading, setDownloading] = useState(0);
  const [lightbox, setLightbox] = useState('');
  const [showUpload, setShowUpload] = useState(false);
  const [expanded, setExpanded] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await api.get(`/api/packs/${encodeURIComponent(slug)}`);
      setPack(d?.pack || null);
      setVersions(Array.isArray(d?.versions) ? d.versions : []);
      setCanEdit(!!d?.can_edit);
      setCanManage(!!d?.can_manage);
    } catch (e) {
      setError(e?.message || '整合包不存在或无权查看');
      setPack(null);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    load();
  }, [load]);

  // 详情页是动态路由（不进 SSG），标题交给客户端补，避免浏览器标签一直是站点默认名
  useEffect(() => {
    if (!pack) return undefined;
    const prev = document.title;
    document.title = `${pack.name} · 整合包仓库 · 我的世界玄剑公会`;
    return () => { document.title = prev; };
  }, [pack]);

  const download = async (v) => {
    if (!requireLogin(navigate, '下载整合包需要先登录玄剑账号')) return;
    setDownloading(v.id);
    try {
      const r = await api.post(`/api/packs/${encodeURIComponent(slug)}/versions/${v.id}/download`);
      triggerDownload(r?.url);
      setVersions((prev) => prev.map((it) => (it.id === v.id ? { ...it, downloads: (it.downloads || 0) + 1 } : it)));
      setPack((prev) => (prev ? { ...prev, downloads: (prev.downloads || 0) + 1 } : prev));
      showToast?.(`开始下载 ${r?.file_name || '整合包'}`, 'success');
    } catch (e) {
      showToast?.(e?.message || '下载失败', 'error');
    } finally {
      setDownloading(0);
    }
  };

  if (loading) {
    return (
      <div className="packs-page">
        <div className="pk-skeleton" style={{ height: 190, marginBottom: 16 }} />
        <div className="pk-skeleton" style={{ height: 320 }} />
      </div>
    );
  }

  if (!pack) {
    return (
      <div className="packs-page">
        <div className="pk-empty">
          {error || '整合包不存在'}
          <br />
          <Link to="/packs">返回整合包仓库</Link>
        </div>
      </div>
    );
  }

  const published = versions.filter((v) => v.status === 'published');
  const latest = published[0] || null;
  const author = pack.author || {};

  return (
    <div className="packs-page">
      <section className="pk-detail-hero">
        {pack.cover_url ? <div className="pk-hero-bg" style={{ backgroundImage: `url(${pack.cover_url})` }} /> : null}
        <div className="pk-hero-shade" />
        <div className="pk-detail-inner">
          <div className="pk-detail-cover">
            {pack.cover_url ? <img src={pack.cover_url} alt="" /> : <span>📦</span>}
          </div>

          <div className="pk-detail-main">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 4 }}>
              <h1>{pack.name}</h1>
              {pack.status !== 'published' ? (
                <span className={'pk-badge' + (pack.status === 'pending' ? ' is-pending' : ' is-rejected')}>
                  {STATUS_TEXT[pack.status] || pack.status}
                </span>
              ) : null}
              {pack.featured ? <span className="pk-badge is-featured">推荐</span> : null}
            </div>

            <p className="pk-detail-summary">{pack.summary}</p>

            <div className="pk-detail-meta">
              <span>
                作者{' '}
                <b>
                  {author.nickname || author.username || '未知'}
                </b>
              </span>
              <span>
                下载 <b>{pack.downloads || 0}</b>
              </span>
              <span>
                版本 <b>{pack.version_count || published.length}</b>
              </span>
              <span>
                更新 <b>{pack.updated_at ? formatDate(pack.updated_at, false) : '未知'}</b>
              </span>
              {pack.license ? (
                <span>
                  许可 <b>{pack.license}</b>
                </span>
              ) : null}
              {pack.source_url ? (
                <a href={pack.source_url} target="_blank" rel="noopener noreferrer" style={{ color: '#9cc3ef' }}>
                  源码 / 主页 ↗
                </a>
              ) : null}
            </div>

            <div className="pk-detail-tags">
              {(pack.categories || []).map((c) => (
                <span key={c} className="pk-tag">
                  {c}
                </span>
              ))}
              {(pack.loaders || []).map((l) => (
                <span key={l} className="pk-tag">
                  {LOADER_LABELS[l] || l}
                </span>
              ))}
              {(pack.game_versions || []).map((g) => (
                <span key={g} className="pk-tag">
                  {g}
                </span>
              ))}
            </div>
          </div>

          <div className="pk-dl">
            {latest ? (
              <button type="button" className="pk-dl-btn" disabled={downloading === latest.id} onClick={() => download(latest)}>
                {downloading === latest.id ? '准备中…' : `下载 ${latest.version}`}
              </button>
            ) : (
              <button type="button" className="pk-dl-btn" disabled>
                暂无已发布版本
              </button>
            )}
            {latest && (
              <div className="pk-dl-hint">
                {formatBytes(latest.file_size)} · .mrpack
                {latest.sha1 ? <br /> : null}
                {latest.sha1 ? `SHA-1 ${String(latest.sha1).slice(0, 12)}…` : ''}
              </div>
            )}
            {canEdit && (
              <button
                type="button"
                className="pk-mini-btn"
                style={{ marginTop: 4 }}
                onClick={() => {
                  if (!requireLogin(navigate, '上传新版本需要先登录')) return;
                  setShowUpload(true);
                }}
              >
                上传新版本
              </button>
            )}
            {canManage && (
              <Link className="pk-mini-btn" to="/admin#packs" style={{ marginTop: 4, textAlign: 'center' }}>
                后台管理
              </Link>
            )}
            <div className="pk-dl-hint">
              安装：打开 PCL2 玄剑公会定制版 → 下载 → 公会整合包，或用启动器直接导入 .mrpack
            </div>
          </div>
        </div>
      </section>

      <div className="pk-tabs">
        <button type="button" className={tab === 'about' ? 'is-on' : ''} onClick={() => setTab('about')}>
          介绍
        </button>
        <button type="button" className={tab === 'versions' ? 'is-on' : ''} onClick={() => setTab('versions')}>
          版本（{versions.length}）
        </button>
        <button type="button" className={tab === 'gallery' ? 'is-on' : ''} onClick={() => setTab('gallery')}>
          截图（{(pack.gallery || []).length}）
        </button>
      </div>

      {tab === 'about' && (
        <div className="pk-panel">
          {pack.description ? (
            <div className="pk-desc">
              <RagMarkdown text={pack.description} />
            </div>
          ) : (
            <p className="pk-hint">作者还没有填写详细介绍。</p>
          )}
        </div>
      )}

      {tab === 'versions' && (
        <div>
          {versions.length === 0 && <div className="pk-empty">还没有任何版本。</div>}
          {versions.map((v) => {
            const open = expanded === v.id;
            const hidden = v.status !== 'published';
            return (
              <div className="pk-version" key={v.id}>
                <div className="pk-version-head">
                  <div className="pk-version-name">
                    <span className="pk-version-num">{v.version}</span>
                    {v.name ? <span>{v.name}</span> : null}
                    {hidden ? (
                      <span className={'pk-status is-' + v.status}>{STATUS_TEXT[v.status] || v.status}</span>
                    ) : null}
                  </div>
                  <div className="pk-version-actions">
                    {v.changelog ? (
                      <button type="button" className="pk-mini-btn" onClick={() => setExpanded(open ? 0 : v.id)}>
                        {open ? '收起说明' : '更新说明'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="pk-mini-btn is-primary"
                      disabled={hidden || downloading === v.id}
                      onClick={() => download(v)}
                    >
                      {downloading === v.id ? '准备中…' : '下载'}
                    </button>
                  </div>
                </div>
                <div className="pk-version-meta">
                  <span>{formatDate(v.published_at || v.created_at)}</span>
                  <span>{formatBytes(v.file_size)}</span>
                  <span>下载 {v.downloads || 0} 次</span>
                  {(v.loaders || []).map((l) => (
                    <span key={l}>{LOADER_LABELS[l] || l}</span>
                  ))}
                  {(v.game_versions || []).slice(0, 4).map((g) => (
                    <span key={g}>{g}</span>
                  ))}
                  {v.sha1 ? <span title={v.sha1}>SHA-1 {String(v.sha1).slice(0, 10)}…</span> : null}
                </div>
                {open && v.changelog ? <div className="pk-version-changelog">{v.changelog}</div> : null}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'gallery' && (
        <div className="pk-panel">
          {(pack.gallery || []).length === 0 ? (
            <p className="pk-hint">作者还没有上传截图。</p>
          ) : (
            <div className="pk-gallery">
              {pack.gallery.map((url) => (
                <button type="button" key={url} onClick={() => setLightbox(url)}>
                  <img src={url} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {lightbox && (
        <div className="pk-lightbox" onClick={() => setLightbox('')} role="presentation">
          <img src={lightbox} alt="" />
        </div>
      )}

      {showUpload && (
        <PackUploadModal
          pack={pack}
          onClose={() => setShowUpload(false)}
          onCreated={() => {
            setShowUpload(false);
            setTab('versions');
            load();
          }}
        />
      )}
    </div>
  );
}
