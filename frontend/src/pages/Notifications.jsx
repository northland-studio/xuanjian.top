import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { timeAgo } from '../utils';

const TYPE_LABELS = {
  like: '点赞', follow: '关注', comment: '评论',
  post_daily: '日报', post_decision: '决策', claim_result: '申报结果',
  task_reward: '任务奖励', transfer: '转账', favorite: '收藏',
  purchase: '消费', discipline: '处分', player_task: '玩家任务',
  chat: '私聊', chat_mention: '被@提及',
  title_grant: '头衔发放', system: '系统通知', projection_cover: '投影封面'
};

export default function Notifications() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) { setLoading(false); return; }
    api.get('/api/notifications')
      .then(data => setNotifications(data.notifications || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [user]);

  const markRead = async (id) => {
    try {
      await api.put(`/api/notifications/${id}/read`);
      setNotifications(prev => prev.map(n => n.id === id ? { ...n, is_read: 1 } : n));
    } catch (e) {}
  };

  const markAllRead = async () => {
    try {
      await api.put('/api/notifications/read-all');
      setNotifications(prev => prev.map(n => ({ ...n, is_read: 1 })));
    } catch (e) {}
  };

  // 点击通知：先标记已读，再按类型跳转
  const handleClick = (n) => {
    if (!n.is_read) markRead(n.id);
    if (n.type === 'like' || n.type === 'follow') {
      // 点赞/关注 → 跳转到点赞人/关注人的主页
      if (n.actor_username) navigate(`/profile/${n.actor_username}`);
    } else if (n.type === 'comment' || n.type === 'post_daily' || n.type === 'post_decision') {
      // 评论/日报/决策更新 → 进入对应帖子
      if (n.post_id) navigate(`/post/${n.post_id}`);
    } else if (n.type === 'title_grant') {
      // 头衔发放 → 直接去「我的库存 → 我的称号」
      navigate('/inventory');
    } else if (n.type === 'chat') {
      // 私聊 → 打开与该用户的私聊页
      if (n.actor_id) navigate(`/chat/${n.actor_id}`);
    } else if (n.type === 'chat_mention') {
      // 被@提及 → 打开与该用户的私聊页（公屏在每页左下角）
      if (n.actor_id) navigate(`/chat/${n.actor_id}`);
    } else if (n.url) {
      // 带自定义跳转路径的通知（如投影封面补图提示 → /projections/:slug）
      navigate(n.url);
    }
  };

  if (!user) {
    return (
      <div className="empty-state">
        <p>请先登录后查看通知</p>
        <a href="/login" className="btn btn-primary mt-3">去登录</a>
      </div>
    );
  }

  const unread = notifications.filter(n => !n.is_read).length;

  return (
    <div className="fade-in-up" style={{ maxWidth: 720, margin: '0 auto' }}>
      <div className="flex-between mb-4">
        <h1 style={{ fontSize: 22, fontWeight: 800 }}>我的通知</h1>
        {unread > 0 && (
          <button className="btn btn-secondary btn-sm" onClick={markAllRead}>全部已读</button>
        )}
      </div>

      {loading ? (
        <div className="loading"><div className="spinner" />加载中...</div>
      ) : notifications.length === 0 ? (
        <div className="empty-state"><p>暂无通知</p></div>
      ) : (
        <div className="flex-col" style={{ gap: 10 }}>
          {notifications.map(n => (
            <div
              key={n.id}
              className={`card ${!n.is_read ? 'notif-unread' : ''}`}
              style={{ padding: 16, cursor: 'pointer', borderColor: !n.is_read ? 'var(--primary)' : undefined }}
              onClick={() => handleClick(n)}
            >
              <div className="flex-between" style={{ marginBottom: 6 }}>
                <span className="badge badge-primary" style={{ fontSize: 11 }}>{TYPE_LABELS[n.type] || n.type}</span>
                <span className="text-secondary" style={{ fontSize: 12 }}>{timeAgo(n.created_at)}</span>
              </div>
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>{n.title}</div>
              <div className="text-secondary" style={{ fontSize: 13 }}>{n.content}</div>
              {!n.is_read && <span className="badge badge-danger" style={{ fontSize: 10, marginTop: 8 }}>未读</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
