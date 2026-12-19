import { useEffect, useState } from 'react';
import { activeSeason } from '../lib/season';
import { eggOf } from '../lib/season-eggs';
import { isSfxEnabled, toggleSfx } from '../lib/season-sfx';
import '../styles/seasons.css';
import '../styles/seasons/memorial.css';
import '../styles/seasons/newyear.css';
import '../styles/seasons/mao.css';
import '../styles/seasons/anniversary.css';
import '../styles/seasons/spring.css';
import '../styles/seasons/nationalday.css';

/**
 * 季节主题横幅 + <html data-season="..."> 同步。
 *
 * - 首屏前 index.html 的 inline 脚本已先给 <html> 打上 data-season（避免配色闪烁）；
 *   这里在客户端挂载后按同一规则再算一遍（含 ?season= 强制预览）并纠正。
 * - 组件只在客户端渲染出横幅（服务端/SSG 输出恒为 null），避免静态页与运行期日期不一致造成的 hydration 冲突。
 * - 每 60s 复查一次，跨零点自动切换。
 */
export default function SeasonBanner() {
  const [season, setSeason] = useState(null);
  const [sfxOn, setSfxOn] = useState(true);

  useEffect(() => {
    setSfxOn(isSfxEnabled());
  }, []);

  const onToggleSfx = () => {
    setSfxOn(toggleSfx());
  };

  useEffect(() => {
    let cancelled = false;

    const refresh = () => {
      if (cancelled) return;
      let s = null;
      try {
        s = activeSeason(new Date(), window.location.search);
      } catch {
        s = null;
      }
      setSeason(s);
      const root = document.documentElement;
      if (s) root.setAttribute('data-season', s.id);
      else root.removeAttribute('data-season');
    };

    refresh();
    const timer = setInterval(refresh, 60000);
    window.addEventListener('popstate', refresh);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('popstate', refresh);
    };
  }, []);

  if (!season) return null;

  return (
    <div className={`season-banner season-banner--${season.id}`} role="note" aria-label={season.label}>
      <div className="season-banner-inner">
        {season.image && (
          <img
            className="season-banner-img"
            src={season.image}
            alt={season.imageAlt}
            width="40"
            height="54"
          />
        )}
        <div className="season-banner-text">
          <span className="season-banner-title">{season.title}</span>
          <span className="season-banner-sub">{season.subtitle}</span>
        </div>
        <span className="season-banner-date">
          {eggOf(season.id) && (
            <button
              type="button"
              className={`season-banner-sfx${sfxOn ? '' : ' is-off'}`}
              onClick={onToggleSfx}
              aria-pressed={sfxOn}
              title="季节彩蛋音效开关"
            >
              {sfxOn ? '音效 开' : '音效 关'}
            </button>
          )}
          {season.dateText}
        </span>
      </div>
    </div>
  );
}
