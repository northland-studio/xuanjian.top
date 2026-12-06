/**
 * 后台「投稿管理」面板
 *
 * 数据来自 /api/submissions（站内令牌 level>=1 可看全部状态）：
 *  - status: submitted / withdrawn / all
 *  - q: 标题/摘要/正文/标签模糊搜索
 *  - page / limit: 分页
 *
 * 动作只有「撤回（下架）」与「恢复」，不做物理删除——与投稿中心的服务端语义保持一致。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useToast } from './UI';
import RagMarkdown from './RagMarkdown';
import { formatDate } from '../utils';
import '../styles/submissions-admin.css';

const STATUS_TABS = [
    { key: 'submitted', label: '待处理' },
    { key: 'withdrawn', label: '已撤回' },
    { key: 'all', label: '全部' }
];

const STATUS_TEXT = {
    submitted: '待处理',
    withdrawn: '已撤回'
};

const PAGE_SIZES = [10, 20, 50];

function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default function SubmissionsAdminPanel() {
    const { showToast } = useToast();
    const [status, setStatus] = useState('submitted');
    const [keyword, setKeyword] = useState('');
    const [appliedKeyword, setAppliedKeyword] = useState('');
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(20);
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [detail, setDetail] = useState(null);
    const [busyId, setBusyId] = useState(0);

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const params = new URLSearchParams({
                status,
                page: String(page),
                limit: String(limit)
            });
            if (appliedKeyword) params.set('q', appliedKeyword);
            const data = await api.get(`/api/submissions?${params.toString()}`);
            setItems(Array.isArray(data.items) ? data.items : []);
            setTotal(Number(data.total) || 0);
        } catch (e) {
            setError(e?.status === 403 ? '当前账号没有查看投稿的权限' : e?.message || '加载投稿失败');
            setItems([]);
            setTotal(0);
        } finally {
            setLoading(false);
        }
    }, [status, page, limit, appliedKeyword]);

    useEffect(() => {
        load();
    }, [load]);

    const totalPages = useMemo(() => Math.max(1, Math.ceil(total / limit)), [total, limit]);

    const switchStatus = (next) => {
        setStatus(next);
        setPage(1);
    };

    const applySearch = (e) => {
        e.preventDefault();
        setAppliedKeyword(keyword.trim());
        setPage(1);
    };

    const changeStatus = async (item, next) => {
        setBusyId(item.id);
        try {
            await api.patch(`/api/submissions/${item.id}`, { status: next });
            showToast?.(next === 'withdrawn' ? '已撤回该投稿' : '已恢复该投稿', 'success');
            setDetail((cur) => (cur && cur.id === item.id ? { ...cur, status: next } : cur));
            await load();
        } catch (e) {
            showToast?.(e?.message || '操作失败', 'error');
        } finally {
            setBusyId(0);
        }
    };

    return (
        <div className="sa-panel">
            <div className="sa-toolbar">
                <div className="sa-filters">
                    {STATUS_TABS.map((t) => (
                        <button
                            key={t.key}
                            type="button"
                            className={`sa-chip${status === t.key ? ' is-active' : ''}`}
                            onClick={() => switchStatus(t.key)}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
                <form className="sa-search" onSubmit={applySearch}>
                    <input
                        className="input"
                        value={keyword}
                        onChange={(e) => setKeyword(e.target.value)}
                        placeholder="搜索标题 / 摘要 / 正文 / 标签"
                    />
                    <button type="submit" className="btn btn-secondary btn-sm">
                        搜索
                    </button>
                    {appliedKeyword && (
                        <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                                setKeyword('');
                                setAppliedKeyword('');
                                setPage(1);
                            }}
                        >
                            清除
                        </button>
                    )}
                </form>
                <button type="button" className="btn btn-secondary btn-sm" onClick={load} disabled={loading}>
                    刷新
                </button>
            </div>

            {error && <div className="sa-alert">{error}</div>}

            <div className="sa-table-wrap">
                <table className="sa-table">
                    <thead>
                        <tr>
                            <th>投稿</th>
                            <th>作者</th>
                            <th>附件</th>
                            <th>状态</th>
                            <th>提交时间</th>
                            <th>操作</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading && (
                            <tr>
                                <td colSpan={6} className="sa-empty">
                                    加载中…
                                </td>
                            </tr>
                        )}
                        {!loading && items.length === 0 && !error && (
                            <tr>
                                <td colSpan={6} className="sa-empty">
                                    当前筛选下没有投稿。
                                </td>
                            </tr>
                        )}
                        {!loading &&
                            items.map((it) => {
                                const images = (it.files || []).filter((f) => f.kind === 'image');
                                const attachments = (it.files || []).filter((f) => f.kind === 'attachment');
                                return (
                                    <tr key={it.id}>
                                        <td className="sa-col-main">
                                            <button type="button" className="sa-title" onClick={() => setDetail(it)}>
                                                {it.title}
                                            </button>
                                            {it.summary && <div className="sa-sub">{it.summary}</div>}
                                            {it.tags && <div className="sa-tags">{it.tags.split(',').map((t) => `#${t}`).join(' ')}</div>}
                                        </td>
                                        <td className="sa-col-author">
                                            <span>{it.author?.nickname || it.author?.username || '未知'}</span>
                                            {it.author?.username && it.author?.nickname && (
                                                <span className="sa-sub">@{it.author.username}</span>
                                            )}
                                        </td>
                                        <td className="sa-col-files">
                                            {images.length > 0 && <span>{images.length} 图</span>}
                                            {attachments.length > 0 && <span>{attachments.length} 附件</span>}
                                            {images.length === 0 && attachments.length === 0 && <span className="sa-sub">无</span>}
                                        </td>
                                        <td>
                                            <span className={`sa-status is-${it.status}`}>{STATUS_TEXT[it.status] || it.status}</span>
                                        </td>
                                        <td className="sa-col-time">{formatDate(it.createdAt)}</td>
                                        <td className="sa-col-actions">
                                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDetail(it)}>
                                                查看
                                            </button>
                                            {it.status === 'submitted' ? (
                                                <button
                                                    type="button"
                                                    className="btn btn-danger btn-sm"
                                                    disabled={busyId === it.id}
                                                    onClick={() => changeStatus(it, 'withdrawn')}
                                                >
                                                    撤回
                                                </button>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary btn-sm"
                                                    disabled={busyId === it.id}
                                                    onClick={() => changeStatus(it, 'submitted')}
                                                >
                                                    恢复
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                    </tbody>
                </table>
            </div>

            <div className="sa-pager">
                <span className="sa-pager-info">
                    共 {total} 条 · 第 {page} / {totalPages} 页
                </span>
                <div className="sa-pager-right">
                    <select
                        className="input sa-page-size"
                        value={limit}
                        onChange={(e) => {
                            setLimit(Number(e.target.value));
                            setPage(1);
                        }}
                    >
                        {PAGE_SIZES.map((n) => (
                            <option key={n} value={n}>
                                每页 {n} 条
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={page <= 1 || loading}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                        上一页
                    </button>
                    <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={page >= totalPages || loading}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                        下一页
                    </button>
                </div>
            </div>

            {detail && (
                <div className="sa-modal-mask" onClick={() => setDetail(null)}>
                    <div className="sa-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="sa-modal-head">
                            <div>
                                <h3>{detail.title}</h3>
                                <div className="sa-modal-meta">
                                    {detail.author?.nickname || detail.author?.username || '未知'} · {formatDate(detail.createdAt)} ·{' '}
                                    <span className={`sa-status is-${detail.status}`}>{STATUS_TEXT[detail.status] || detail.status}</span>
                                </div>
                            </div>
                            <button type="button" className="sa-close" onClick={() => setDetail(null)} aria-label="关闭">
                                ×
                            </button>
                        </div>

                        <div className="sa-modal-body">
                            {detail.summary && <p className="sa-modal-summary">{detail.summary}</p>}
                            {detail.tags && <div className="sa-tags">{detail.tags.split(',').map((t) => `#${t}`).join(' ')}</div>}
                            {detail.sourceUrl && (
                                <p className="sa-modal-link">
                                    来源：
                                    <a href={detail.sourceUrl} target="_blank" rel="noopener noreferrer">
                                        {detail.sourceUrl}
                                    </a>
                                </p>
                            )}

                            <div className="sa-modal-content">
                                <RagMarkdown text={detail.content} />
                            </div>

                            {(detail.files || []).some((f) => f.kind === 'image') && (
                                <div className="sa-modal-images">
                                    {detail.files
                                        .filter((f) => f.kind === 'image')
                                        .map((f, i) => (
                                            <a key={i} href={f.url} target="_blank" rel="noopener noreferrer">
                                                <img src={f.url} alt={f.name || `图 ${i + 1}`} />
                                            </a>
                                        ))}
                                </div>
                            )}

                            {(detail.files || []).some((f) => f.kind === 'attachment') && (
                                <ul className="sa-modal-files">
                                    {detail.files
                                        .filter((f) => f.kind === 'attachment')
                                        .map((f, i) => (
                                            <li key={i}>
                                                <a href={f.url} target="_blank" rel="noopener noreferrer">
                                                    {f.name || '附件'}
                                                </a>
                                                <span className="sa-sub">{formatSize(f.size)}</span>
                                            </li>
                                        ))}
                                </ul>
                            )}
                        </div>

                        <div className="sa-modal-foot">
                            {detail.status === 'submitted' ? (
                                <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    disabled={busyId === detail.id}
                                    onClick={() => changeStatus(detail, 'withdrawn')}
                                >
                                    撤回该投稿
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    disabled={busyId === detail.id}
                                    onClick={() => changeStatus(detail, 'submitted')}
                                >
                                    恢复该投稿
                                </button>
                            )}
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDetail(null)}>
                                关闭
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
