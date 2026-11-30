import { useRef, useState } from 'react';
import { api, uploadImage, uploadPackFile } from '../api';
import { useToast } from './UI';

const CATEGORY_OPTIONS = ['优化', '整合', '生存', '建筑', '科技', '冒险', '空岛', '小游戏', '剧情', '其他'];
const LOADER_OPTIONS = [
  { key: 'fabric', label: 'Fabric' },
  { key: 'forge', label: 'Forge' },
  { key: 'neoforge', label: 'NeoForge' },
  { key: 'quilt', label: 'Quilt' },
  { key: 'vanilla', label: '原版' }
];

function toggle(list, value) {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function splitList(text) {
  return String(text || '')
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * 上传整合包 / 给已有整合包追加版本
 * - 不传 pack：两步（填写信息 → 上传文件）
 * - 传 pack：只上传新版本
 */
export default function PackUploadModal({ onClose, onCreated, pack = null }) {
  const { showToast } = useToast();
  const onlyVersion = !!pack;

  const [step, setStep] = useState(onlyVersion ? 2 : 1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // 整合包信息
  const [name, setName] = useState(pack?.name || '');
  const [summary, setSummary] = useState(pack?.summary || '');
  const [description, setDescription] = useState(pack?.description || '');
  const [categories, setCategories] = useState(pack?.categories || []);
  const [loaders, setLoaders] = useState(pack?.loaders || []);
  const [gameVersions, setGameVersions] = useState((pack?.game_versions || []).join(', '));
  const [license, setLicense] = useState(pack?.license || '');
  const [sourceUrl, setSourceUrl] = useState(pack?.source_url || '');
  const [cover, setCover] = useState(pack?.cover_url || '');
  const [coverBusy, setCoverBusy] = useState(false);
  const [gallery, setGallery] = useState(pack?.gallery || []);
  const [galleryBusy, setGalleryBusy] = useState(false);

  // 版本信息
  const [version, setVersion] = useState('');
  const [versionName, setVersionName] = useState('');
  const [changelog, setChangelog] = useState('');
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploaded, setUploaded] = useState(null);

  const coverInput = useRef(null);
  const galleryInput = useRef(null);
  const packInput = useRef(null);

  const pickCover = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setCoverBusy(true);
    setError('');
    try {
      const url = await uploadImage(f);
      setCover(url);
    } catch (err) {
      setError(err?.message || '封面图上传失败');
    } finally {
      setCoverBusy(false);
    }
  };

  const pickGallery = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    setGalleryBusy(true);
    setError('');
    try {
      const urls = [];
      for (const f of files.slice(0, 8 - gallery.length)) {
        // eslint-disable-next-line no-await-in-loop
        const url = await uploadImage(f);
        urls.push(url);
      }
      setGallery((prev) => [...prev, ...urls].slice(0, 8));
    } catch (err) {
      setError(err?.message || '截图上传失败');
    } finally {
      setGalleryBusy(false);
    }
  };

  const pickPackFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!/\.mrpack$/i.test(f.name)) {
      setError('只支持 .mrpack 整合包文件（用 PCL / Modrinth 导出的整合包）');
      return;
    }
    setFile(f);
    setUploaded(null);
    setError('');
    setUploading(true);
    setProgress(0);
    try {
      const info = await uploadPackFile(f, (p) => setProgress(p));
      setUploaded(info);
      if (!version) {
        const guess = String(f.name).replace(/\.mrpack$/i, '').match(/(\d+\.\d+\.\d+[\w.+-]*)$/);
        if (guess) setVersion(guess[1]);
      }
    } catch (err) {
      setError(err?.message || '整合包上传失败');
      setFile(null);
    } finally {
      setUploading(false);
    }
  };

  const goVersionStep = () => {
    if (name.trim().length < 2) return setError('整合包名称至少 2 个字符');
    if (!summary.trim()) return setError('请填写一句话简介');
    setError('');
    setStep(2);
  };

  const submit = async () => {
    if (submitting) return;
    if (!version.trim()) return setError('请填写版本号，例如 1.0.0');
    if (!uploaded) return setError('请先上传 .mrpack 文件');

    setSubmitting(true);
    setError('');
    try {
      let packId = pack?.id;
      let slug = pack?.slug;
      let message = '';

      if (!onlyVersion) {
        const created = await api.post('/api/packs', {
          name: name.trim(),
          summary: summary.trim(),
          description,
          categories,
          loaders,
          game_versions: splitList(gameVersions),
          license: license.trim(),
          source_url: sourceUrl.trim(),
          cover_url: cover,
          gallery
        });
        packId = created.id;
        slug = created.slug;
        message = created.message || '';
      }

      const createdVersion = await api.post(`/api/packs/${packId}/versions`, {
        version: version.trim(),
        name: versionName.trim(),
        changelog,
        game_versions: splitList(gameVersions),
        loaders,
        file_key: uploaded.key,
        file_url: uploaded.url,
        file_name: uploaded.file_name,
        file_size: uploaded.file_size,
        sha1: uploaded.sha1
      });

      showToast?.(createdVersion?.message || message || '已提交', 'success');
      onCreated?.(slug);
    } catch (err) {
      setError(err?.message || '提交失败，请稍后重试');
      setSubmitting(false);
    }
  };

  return (
    <div className="pk-modal-mask" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && !submitting && onClose?.()}>
      <div className="pk-modal">
        <div className="pk-modal-head">
          <h3>{onlyVersion ? `上传新版本 · ${pack.name}` : '上传整合包'}</h3>
          <button type="button" onClick={() => !submitting && onClose?.()} aria-label="关闭">
            ✕
          </button>
        </div>

        <div className="pk-modal-body">
          {!onlyVersion && (
            <div className="pk-steps">
              <div className={'pk-step' + (step === 1 ? ' is-on' : '')}>
                <b>1</b> 整合包信息
              </div>
              <div className={'pk-step' + (step === 2 ? ' is-on' : '')}>
                <b>2</b> 版本与文件
              </div>
            </div>
          )}

          {error && <div className="pk-alert is-warn">{error}</div>}

          {step === 1 && !onlyVersion && (
            <>
              <div className="form-group">
                <label className="form-label">整合包名称 *</label>
                <input
                  className="form-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：玄剑优化包"
                  maxLength={80}
                />
              </div>

              <div className="form-group">
                <label className="form-label">一句话简介 *</label>
                <input
                  className="form-input"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="例如：95 个 Mod，含玄剑小地图与官网账号集成"
                  maxLength={200}
                />
              </div>

              <div className="form-group">
                <label className="form-label">分类（可多选）</label>
                <div className="pk-filter-list">
                  {CATEGORY_OPTIONS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={'pk-chip' + (categories.includes(c) ? ' is-on' : '')}
                      onClick={() => setCategories((prev) => toggle(prev, c))}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">加载器</label>
                <div className="pk-filter-list">
                  {LOADER_OPTIONS.map((l) => (
                    <button
                      key={l.key}
                      type="button"
                      className={'pk-chip' + (loaders.includes(l.key) ? ' is-on' : '')}
                      onClick={() => setLoaders((prev) => toggle(prev, l.key))}
                    >
                      {l.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pk-form-row">
                <div className="form-group">
                  <label className="form-label">游戏版本</label>
                  <input
                    className="form-input"
                    value={gameVersions}
                    onChange={(e) => setGameVersions(e.target.value)}
                    placeholder="26.2, 1.21.11"
                  />
                  <p className="pk-hint">多个版本用逗号分隔，会用于筛选与启动器安装判断。</p>
                </div>
                <div className="form-group">
                  <label className="form-label">许可证</label>
                  <input
                    className="form-input"
                    value={license}
                    onChange={(e) => setLicense(e.target.value)}
                    placeholder="例如：MIT / 仅内部使用"
                  />
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">源码 / 主页地址</label>
                <input
                  className="form-input"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://github.com/…"
                />
              </div>

              <div className="form-group">
                <label className="form-label">封面图</label>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button type="button" className="pk-mini-btn" onClick={() => coverInput.current?.click()} disabled={coverBusy}>
                    {coverBusy ? '上传中…' : cover ? '更换封面' : '选择图片'}
                  </button>
                  {cover && (
                    <>
                      <img src={cover} alt="" style={{ width: 96, height: 54, objectFit: 'cover', borderRadius: 8 }} />
                      <button type="button" className="pk-mini-btn" onClick={() => setCover('')}>
                        移除
                      </button>
                    </>
                  )}
                  <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} />
                </div>
                <p className="pk-hint">建议 16:9，最大 5MB。</p>
              </div>

              <div className="form-group">
                <label className="form-label">游戏截图（最多 8 张）</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  {gallery.map((url) => (
                    <span key={url} style={{ position: 'relative' }}>
                      <img src={url} alt="" style={{ width: 88, height: 52, objectFit: 'cover', borderRadius: 6 }} />
                      <button
                        type="button"
                        onClick={() => setGallery((prev) => prev.filter((u) => u !== url))}
                        style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: '50%', border: 0, cursor: 'pointer' }}
                        aria-label="移除截图"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  className="pk-mini-btn"
                  onClick={() => galleryInput.current?.click()}
                  disabled={galleryBusy || gallery.length >= 8}
                >
                  {galleryBusy ? '上传中…' : '添加截图'}
                </button>
                <input ref={galleryInput} type="file" accept="image/*" multiple hidden onChange={pickGallery} />
              </div>

              <div className="form-group">
                <label className="form-label">详细介绍（支持 Markdown）</label>
                <textarea
                  className="form-textarea"
                  rows={6}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="整合包包含什么、怎么玩、注意事项…"
                />
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="pk-alert is-info">
                普通成员上传的版本需要管理员审核后才会公开；管理员与超管账号直接发布。
              </div>

              <div className="pk-file-drop" onClick={() => !uploading && packInput.current?.click()}>
                <strong>{file ? file.name : '点击选择 .mrpack 整合包文件'}</strong>
                {uploaded ? (
                  <>
                    {formatBytes(uploaded.file_size)} · SHA-1 {String(uploaded.sha1 || '').slice(0, 12)}…
                  </>
                ) : uploading ? (
                  `上传中 ${progress}%`
                ) : (
                  '文件最大 512MB，用 PCL / Modrinth 导出为 .mrpack'
                )}
                <input ref={packInput} type="file" accept=".mrpack" hidden onChange={pickPackFile} />
              </div>

              {uploading && (
                <div className="pk-progress">
                  <span style={{ width: `${progress}%` }} />
                </div>
              )}

              <div className="pk-form-row" style={{ marginTop: 14 }}>
                <div className="form-group">
                  <label className="form-label">版本号 *</label>
                  <input
                    className="form-input"
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                    placeholder="1.0.0"
                    maxLength={32}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">版本名称（可选）</label>
                  <input
                    className="form-input"
                    value={versionName}
                    onChange={(e) => setVersionName(e.target.value)}
                    placeholder="例如：周年庆版"
                    maxLength={60}
                  />
                </div>
              </div>

              {!onlyVersion && (
                <div className="form-group">
                  <label className="form-label">游戏版本 / 加载器</label>
                  <input
                    className="form-input"
                    value={gameVersions}
                    onChange={(e) => setGameVersions(e.target.value)}
                    placeholder="26.2"
                  />
                </div>
              )}

              <div className="form-group">
                <label className="form-label">更新说明</label>
                <textarea
                  className="form-textarea"
                  rows={4}
                  value={changelog}
                  onChange={(e) => setChangelog(e.target.value)}
                  placeholder="这一版改了什么、修了哪些问题…"
                />
              </div>
            </>
          )}
        </div>

        <div className="pk-modal-foot">
          {!onlyVersion && step === 2 && (
            <button type="button" className="pk-mini-btn" onClick={() => setStep(1)} disabled={submitting}>
              上一步
            </button>
          )}
          <button type="button" className="pk-mini-btn" onClick={() => !submitting && onClose?.()}>
            取消
          </button>
          {step === 1 && !onlyVersion ? (
            <button type="button" className="pk-mini-btn is-primary" onClick={goVersionStep}>
              下一步
            </button>
          ) : (
            <button type="button" className="pk-mini-btn is-primary" onClick={submit} disabled={submitting || uploading}>
              {submitting ? '提交中…' : '提交'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
