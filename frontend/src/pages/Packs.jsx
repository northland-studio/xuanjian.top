import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/UI';
import PackUploadModal from '../components/PackUploadModal';
import { formatDate, requireLogin } from '../utils';
import '../styles/packs.css';

const SORTS = [
  { key: 'downloads', label: '下载最多' },
  { key: 'new', label: '最近更新' },
  { key: 'name', label: '名称' }
];

const LOADER_LABELS = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  vanilla: '原版'
};

function initials(name) {
  const s = String(name || '玄').trim();
  return s ? s.slice(0, 1) : '玄';
}

/**
 * 整合包仓库：Modrinth 式浏览（左侧筛选 + 卡片网格），支持上传、审核状态展示
 */
export default function Packs() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [params, setParams] = useSearchParams();

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [facets, setFacets] = useState({ categories: [], loaders: [], game_versions: [] });
  const [showUpload, setShowUpload] = useState(false);

  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') || '';
  const category = params.get('category') || '';
  const loader = params.get('loader') || '';
  const gameVersion = params.get('gv') || '';
  const sort = params.get('sort') || 'downloads';

  const [searchInput, setSearchInput] = useState(q);

  const patchParams = useCallback(
    (patch) => {
      const next = new URLSearchParams(params);
      Object.entries(patch).forEach(([k, v]) => {
        if (v === '' || v === null || v === undefined) next.delete(k);
        else next.set(k, String(v));
      });
      if (!('page' in patch)) next.delete('page');
      setParams(next, { replace: true });
    },
    [params, setParams]
  );

  useEffect(() => {
    setSearchInput(q);
  }, [q]);

  useEffect(() => {
    let alive = true;
    api
      .get('/api/packs/facets')
      .then((d) => {
        if (alive && d) setFacets({ categories: d.categories || [], loaders: d.loaders || [], game_versions: d.game_versions || [] });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const qs = new URLSearchParams();
    qs.set('page', page);
    qs.set('limit', '24');
    if (q) qs.set('q', q);
    if (category) qs.set('category', category);
    if (loader) qs.set('loader', loader);
    if (gameVersion) qs.set('game_version', gameVersion);
    if (sort) qs.set('sort', sort);

    api
      .get(`/api/packs?${qs.toString()}`)
      .then((d) => {
        if (!alive) return;
        setItems(Array.isArray(d?.packs) ? d.packs : []);
        setTotal(Number(d?.total) || 0);
        setTotalPages(Math.max(1, Number(d?.totalPages) || 1));
      })
      .catch((e) => {
        if (!alive) return;
        setItems([]);
        setTotal(0);
        setTotalPages(1);
        showToast?.(e?.message || '整合包列表加载失败', 'error');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [page, q, category, loader, gameVersion, sort, showToast]);

  const activeFilters = [category, loader, gameVersion].filter(Boolean).length;
  const canUpload = !!user;

  const openUpload = () => {
    if (!requireLogin(navigate, '上传整合包需要先登录玄剑账号')) return;
    setShowUpload(true);
  };

  return (
    <div className="packs-page">
      <section className="pk-hero">
        <h1>整合包仓库</h1>
        <p>
          玄剑公会官方与成员贡献的 Minecraft 整合包。每个整合包提供多个历史版本，可直接用「PCL2 玄剑公会定制版」
          的整合包页一键安装；成员上传的版本经过审核后才会公开。
        </p>
        <div className="pk-hero-actions">
          <form
            className="pk-search"
            onSubmit={(e) => {
              e.preventDefault();
              patchParams({ q: searchInput.trim() });
            }}
          >
            <input
              className="input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索整合包名称、简介、标签…"
              aria-label="搜索整合包"
            />
            <button type="submit" title="搜索">
              ⌕
            </button>
          </form>
          <button type="button" className="pk-btn-solid" onClick={openUpload}>
            {canUpload ? '上传整合包' : '登录后上传'}
          </button>
          <Link className="pk-btn-ghost" to="/packs?sort=new" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
            最新收录
          </Link>
        </div>
      </section>

      <div className="pk-shell">
        <aside className="pk-filters">
          <div className="pk-filter-group">
            <div className="pk-filter-title">
              <span>分类</span>
              {category && (
                <button type="button" className="pk-mini-btn" onClick={() => patchParams({ category: '' })}>
                  清除
                </button>
              )}
            </div>
            <div className="pk-filter-list">
              {facets.categories.length === 0 && <span className="pk-hint">暂无分类数据</span>}
              {facets.categories.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  className={'pk-chip' + (category === c.value ? ' is-on' : '')}
                  onClick={() => patchParams({ category: category === c.value ? '' : c.value })}
                >
                  {c.value}
                  {c.count ? <span className="pk-chip-count">{c.count}</span> : null}
                </button>
              ))}
            </div>
          </div>

          <div className="pk-filter-group">
            <div className="pk-filter-title">
              <span>加载器</span>
              {loader && (
                <button type="button" className="pk-mini-btn" onClick={() => patchParams({ loader: '' })}>
                  清除
                </button>
              )}
            </div>
            <div className="pk-filter-list">
              {facets.loaders.length === 0 && <span className="pk-hint">暂无数据</span>}
              {facets.loaders.map((l) => (
                <button
                  key={l.value}
                  type="button"
                  className={'pk-chip' + (loader === l.value ? ' is-on' : '')}
                  onClick={() => patchParams({ loader: loader === l.value ? '' : l.value })}
                >
                  {LOADER_LABELS[l.value] || l.value}
                  {l.count ? <span className="pk-chip-count">{l.count}</span> : null}
                </button>
              ))}
            </div>
          </div>

          <div className="pk-filter-group">
            <div className="pk-filter-title">
              <span>游戏版本</span>
              {gameVersion && (
                <button type="button" className="pk-mini-btn" onClick={() => patchParams({ gv: '' })}>
                  清除
                </button>
              )}
            </div>
            <div className="pk-filter-list">
              {facets.game_versions.slice(0, 16).map((g) => (
                <button
                  key={g.value}
                  type="button"
                  className={'pk-chip' + (gameVersion === g.value ? ' is-on' : '')}
                  onClick={() => patchParams({ gv: gameVersion === g.value ? '' : g.value })}
                >
                  {g.value}
                  {g.count ? <span className="pk-chip-count">{g.count}</span> : null}
                </button>
              ))}
              {facets.game_versions.length === 0 && <span className="pk-hint">暂无数据</span>}
            </div>
          </div>

          <div className="pk-filter-group">
            <button
              type="button"
              className="pk-filter-reset"
              onClick={() => setParams(new URLSearchParams(), { replace: true })}
            >
              重置全部筛选{activeFilters ? `（${activeFilters}）` : ''}
            </button>
          </div>
        </aside>

        <section>
          <div className="pk-toolbar">
            <div className="pk-toolbar-count">
              共 <b>{total}</b> 个整合包
              {q ? ` · 关键词「${q}」` : ''}
            </div>
            <div className="pk-sort">
              {SORTS.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  className={sort === s.key ? 'is-on' : ''}
                  onClick={() => patchParams({ sort: s.key })}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="pk-grid">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="pk-skeleton" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="pk-empty">
              没有找到匹配的整合包。
              <br />
              换一组筛选条件，或者上传你的第一个整合包。
            </div>
          ) : (
            <div className="pk-grid">
              {items.map((p) => (
                <Link key={p.id} to={`/packs/${p.slug}`} className="pk-card">
                  <div className="pk-card-cover">
                    {p.cover_url ? (
                      <img src={p.cover_url} alt="" loading="lazy" />
                    ) : (
                      <span className="pk-cover-fallback">📦</span>
                    )}
                    <div className="pk-card-badges">
                      {p.featured ? <span className="pk-badge is-featured">推荐</span> : null}
                      {p.status && p.status !== 'published' ? (
                        <span className={'pk-badge' + (p.status === 'pending' ? ' is-pending' : ' is-rejected')}>
                          {p.status === 'pending' ? '待审核' : p.status === 'rejected' ? '未通过' : '已下架'}
                        </span>
                      ) : null}
                      {Array.isArray(p.game_versions) && p.game_versions.length > 0 ? (
                        <span className="pk-badge">{p.game_versions[0]}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="pk-card-body">
                    <h3 className="pk-card-title">{p.name}</h3>
                    <p className="pk-card-summary">{p.summary || '这个整合包还没有写简介。'}</p>
                    <div className="pk-card-tags">
                      {(Array.isArray(p.categories) ? p.categories : []).slice(0, 3).map((c) => (
                        <span key={c} className="pk-tag">
                          {c}
                        </span>
                      ))}
                    </div>
                    <div className="pk-card-foot">
                      <span className="pk-card-author">
                        {p.author?.avatar ? (
                          <img src={p.author.avatar} alt="" loading="lazy" />
                        ) : (
                          <span className="pk-avatar-fallback">{initials(p.author?.nickname || p.author?.username)}</span>
                        )}
                        <span>{p.author?.nickname || p.author?.username || '未知作者'}</span>
                      </span>
                      <span title={`${p.version_count || 0} 个版本 · 最近更新 ${p.updated_at ? formatDate(p.updated_at) : '未知'}`}>
                        ⤓ {p.downloads || 0}
                      </span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="pk-pager">
              <button type="button" disabled={page <= 1} onClick={() => patchParams({ page: page - 1 })}>
                上一页
              </button>
              <span>
                第 {page} / {totalPages} 页
              </span>
              <button type="button" disabled={page >= totalPages} onClick={() => patchParams({ page: page + 1 })}>
                下一页
              </button>
            </div>
          )}
        </section>
      </div>

      {showUpload && (
        <PackUploadModal
          onClose={() => setShowUpload(false)}
          onCreated={(slug) => {
            setShowUpload(false);
            showToast?.('整合包已提交', 'success');
            if (slug) navigate(`/packs/${slug}`);
            else patchParams({ page: 1 });
          }}
        />
      )}
    </div>
  );
}
