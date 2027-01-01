/**
 * 前端权限工具（仅用于**体验**：菜单/按钮显示与路由门控）
 *
 * 重要：前端隐藏不等于安全。所有权限的真实边界都在后端
 * （middleware/auth.js + lib/permissions/*，每次请求实时计算）。
 *
 * 这里只读 /api/auth/me 返回的 permissions 快照（权限节点数组），
 * 不做任何「等级」推导 —— 角色 → 权限节点的映射完全在后端。
 */
import { useAuth } from '../../context/AuthContext';

/** 用户是否拥有某个权限（/api/auth/me 返回的 permissions 快照） */
export function hasPermission(user, key) {
  if (!user || !Array.isArray(user.permissions)) return false;
  return user.permissions.includes(key);
}

export function hasAnyPermission(user, keys) {
  if (!user || !Array.isArray(keys)) return false;
  return keys.some(k => hasPermission(user, k));
}

export function hasAllPermissions(user, keys) {
  if (!user || !Array.isArray(keys)) return false;
  return keys.every(k => hasPermission(user, k));
}

/** 权限管理员（持有 admin.permissions.manage 或 admin.super） */
export function isPermissionAdmin(user) {
  if (!user) return false;
  return hasAnyPermission(user, ['admin.super', 'admin.permissions.manage']);
}

/** 是否可以进入 /admin（持有 admin.enter） */
export function canEnterAdmin(user) {
  if (!user) return false;
  return hasPermission(user, 'admin.enter');
}

/** 管理员（持有 admin.enter） */
export function isAdmin(user) {
  return hasPermission(user, 'admin.enter');
}

/** 超级管理员（持有 admin.super） */
export function isSuperAdmin(user) {
  return hasPermission(user, 'admin.super');
}

/** 是否具备贡献点经济资格（后端 economy.contribution_points.access 的展示镜像） */
export function isEconomyMember(user) {
  return !!user && !!user.economy && user.economy.access === true;
}

/** 需要贡献点经济资格的导航入口（无资格时前端隐藏；后端同样会拒绝） */
export const ECONOMY_NAV_PATHS = [
  '/pay',
  '/pay/records',
  '/trade',
  '/claims',
  '/shop',
  '/inventory',
  '/tasks',
  '/checkin'
];

/** 需要特定权限节点的导航入口（任一命中即显示；外会角色无 shared.access） */
export const NAV_PERMISSIONS = {
  '/shared-accounts': ['shared.access']
};

/** 是否隐藏某导航项（只对已登录用户做体验层隐藏：经济资格 / 权限节点） */
export function shouldHideNavItem(user, to) {
  if (!user) return false;
  if (!isEconomyMember(user) && ECONOMY_NAV_PATHS.some(p => to === p || to.startsWith(`${p}/`))) return true;
  const keys = NAV_PERMISSIONS[to];
  if (keys && Array.isArray(user.permissions)) {
    return !keys.some(k => user.permissions.includes(k));
  }
  return false;
}

/**
 * Admin 页签 → 所需权限（任一命中即可）。
 * 未列出的页签按 admin.enter 处理（后端对应路由同样以 admin.enter 为闸门）。
 */
export const TAB_PERMISSIONS = {
  dashboard: ['admin.dashboard.view', 'admin.statistics.view'],
  banners: ['admin.theme.manage'],
  users: ['admin.users.view'],
  push: ['admin.users.view'],
  posts: ['admin.posts.moderate'],
  wiki: ['wiki.access'],
  announcements: ['announcement.create', 'announcement.edit', 'announcement.publish', 'announcement.delete'],
  logs: ['economy.contribution_points.manage'],
  contrib: ['economy.contribution_points.adjust', 'economy.contribution_points.manage'],
  permissions: ['admin.permissions.view', 'admin.permissions.manage'],
  packs: ['packs.review', 'packs.manage', 'packs.upload'],
  projections: ['admin.enter'],
  shared: ['shared.manage', 'shared.review'],
  submissions: ['packs.upload', 'packs.review', 'packs.manage'],
  live: ['live.manage', 'live.chat.moderate'],
  gis: ['gis.admin'],
  market: ['market.access', 'market.product.review', 'market.shop.manage', 'market.order.manage', 'market.dispute.manage', 'market.finance.manage'],
  rag: ['admin.super']
};

/** 仅超级管理员可见的页签 */
export const SUPER_ONLY_TABS = ['rag'];

/** 可看到某 Admin 页签 */
export function canSeeAdminTab(user, key) {
  if (!user) return false;
  if (SUPER_ONLY_TABS.includes(key)) return hasPermission(user, 'admin.super');
  const perms = TAB_PERMISSIONS[key];
  if (!perms) return hasPermission(user, 'admin.enter');
  return hasAnyPermission(user, perms);
}

/** 组件 hook：直接拿到当前 user 与判定函数 */
export function usePermissions() {
  const { user } = useAuth();
  return {
    user,
    hasPermission: (k) => hasPermission(user, k),
    hasAnyPermission: (keys) => hasAnyPermission(user, keys),
    isPermissionAdmin: isPermissionAdmin(user),
    canEnterAdmin: canEnterAdmin(user),
    isEconomyMember: isEconomyMember(user),
    canSeeAdminTab: (k) => canSeeAdminTab(user, k)
  };
}
