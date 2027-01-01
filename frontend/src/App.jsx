import { lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import Layout from './components/Layout';
import AnnouncementPopup from './components/AnnouncementPopup';
import NotifyPermissionModal from './components/NotifyPermissionModal';
import UpdateCheck from './components/UpdateCheck';
import Home from './pages/Home';
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const Settings = lazy(() => import('./pages/Settings'));
const Profile = lazy(() => import('./pages/Profile'));
const ContentList = lazy(() => import('./pages/ContentList'));
const PostDetail = lazy(() => import('./pages/PostDetail'));
const Editor = lazy(() => import('./pages/Editor'));
const Shop = lazy(() => import('./pages/Shop'));
const Rankings = lazy(() => import('./pages/Rankings'));
const Team = lazy(() => import('./pages/Team'));
const Social = lazy(() => import('./pages/Social'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Checkin = lazy(() => import('./pages/Checkin'));
const Claims = lazy(() => import('./pages/Claims'));
const Inventory = lazy(() => import('./pages/Inventory'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const Admin = lazy(() => import('./pages/Admin'));
const Tasks = lazy(() => import('./pages/Tasks'));
const Following = lazy(() => import('./pages/Following'));
const Trade = lazy(() => import('./pages/Trade'));
const Economics = lazy(() => import('./pages/Economics'));
const StockIndex = lazy(() => import('./pages/StockIndex'));
const Live = lazy(() => import('./pages/Live'));
const Donation = lazy(() => import('./pages/Donation'));
const Mods = lazy(() => import('./pages/Mods'));
const Projections = lazy(() => import('./pages/Projections'));
const ProjectionDetail = lazy(() => import('./pages/ProjectionDetail'));
const Packs = lazy(() => import('./pages/Packs'));
const PackDetail = lazy(() => import('./pages/PackDetail'));
const Submissions = lazy(() => import('./pages/Submissions'));
const Freeze = lazy(() => import('./pages/Freeze'));
const Gdars = lazy(() => import('./pages/Gdars'));
const Gmirs = lazy(() => import('./pages/Gmirs'));
const PayConfirm = lazy(() => import('./pages/PayConfirm'));
const Pay = lazy(() => import('./pages/Pay'));
const PayIntent = lazy(() => import('./pages/PayIntent'));
const PayCharge = lazy(() => import('./pages/PayCharge'));
const PayChargeNew = lazy(() => import('./pages/PayChargeNew'));
const PayRecords = lazy(() => import('./pages/PayRecords'));
const PayAdmin = lazy(() => import('./pages/PayAdmin'));
const ChatPage = lazy(() => import('./pages/ChatPage'));
const SharedAccounts = lazy(() => import('./pages/SharedAccounts'));
import Wiki from './pages/Wiki';
import WikiPage from './pages/WikiPage';
import WikiCategory from './pages/WikiCategory';
import WikiSearch from './pages/WikiSearch';
const WikiEditor = lazy(() => import('./pages/WikiEditor'));
const MySubmissions = lazy(() => import('./pages/MySubmissions'));
const WikiHistory = lazy(() => import('./pages/WikiHistory'));
const Privacy = lazy(() => import('./pages/Privacy'));
const Market = lazy(() => import('./pages/Market'));
const MarketStore = lazy(() => import('./pages/MarketStore'));
const MarketProduct = lazy(() => import('./pages/MarketProduct'));
const MarketMap = lazy(() => import('./pages/MarketMap'));
const MarketOrders = lazy(() => import('./pages/MarketOrders'));
const MarketMerchant = lazy(() => import('./pages/MarketMerchant'));
const Gis = lazy(() => import('./pages/Gis'));
import GisErrorBoundary from './components/gis/GisErrorBoundary';

// 主站路由：统一包裹在 Layout（含主站导航/页脚）内
function MainSite() {
  return (
    <Layout>
      <Suspense fallback={<div style={{ padding: "120px 16px", textAlign: "center", color: "#8a94a6", fontSize: 14 }}>加载中…</div>}><Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/profile/:username" element={<Profile />} />
        <Route path="/daily" element={<ContentList type="daily" title="公会日报" />} />
        <Route path="/decision" element={<ContentList type="decision" title="决策公示" />} />
        <Route path="/forum" element={<ContentList type="forum" title="公会贴吧" />} />
        {/* Wiki 知识库：首页 / 搜索 / 分类 / 编辑 / 历史 / 文章（静态段优先级高于 :slug） */}
        <Route path="/wiki" element={<Wiki />} />
        <Route path="/wiki/search" element={<WikiSearch />} />
        <Route path="/wiki/category/:slug" element={<WikiCategory />} />
        <Route path="/wiki/editor" element={<WikiEditor />} />
        <Route path="/wiki/editor/:id" element={<WikiEditor />} />
        <Route path="/wiki/my-submissions" element={<MySubmissions />} />
        <Route path="/wiki/:slug/history" element={<WikiHistory />} />
        <Route path="/wiki/:slug" element={<WikiPage />} />
        <Route path="/post/:id" element={<PostDetail />} />
        <Route path="/posts/:id" element={<PostDetail />} />
        <Route path="/editor" element={<Editor />} />
        <Route path="/editor/:id" element={<Editor />} />
        <Route path="/shop" element={<Shop />} />
        <Route path="/rankings" element={<Rankings />} />
        <Route path="/team" element={<Team />} />
        <Route path="/social" element={<Social />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/checkin" element={<Checkin />} />
        <Route path="/claims" element={<Claims />} />
        <Route path="/inventory" element={<Inventory />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/following" element={<Following />} />
        <Route path="/trade" element={<Trade />} />
        <Route path="/economics" element={<Economics />} />
          <Route path="/stocks" element={<StockIndex />} />
        <Route path="/donation" element={<Donation />} />
        <Route path="/mods" element={<Mods />} />
        {/* 紫雪坊市（公会集市）：静态段优先于 :id，避免 /market/map 被当成店铺 ID
            管理端不单独设页，统一挂在管理后台 /admin#market（见 pages/Admin.jsx 的「集市管理」） */}
        <Route path="/market" element={<Market />} />
        <Route path="/market/map" element={<MarketMap />} />
        <Route path="/market/orders" element={<MarketOrders />} />
        <Route path="/market/merchant" element={<MarketMerchant />} />
        <Route path="/market/store/:id" element={<MarketStore />} />
        <Route path="/market/product/:id" element={<MarketProduct />} />
        {/* 玄剑 GIS：世界地图、城区/道路/Marker 编辑审核、地形与历史地图 */}
        <Route path="/gis" element={<GisErrorBoundary><Gis /></GisErrorBoundary>} />
        <Route path="/live" element={<Live />} />
        <Route path="/live/e/:eventSlug" element={<Live />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/:userId" element={<ChatPage />} />
        <Route path="/projections" element={<Projections />} />
        <Route path="/projections/:slug" element={<ProjectionDetail />} />
        {/* 公会共享号预约（时段预约 / 取码 / 协议 / 事故申报） */}
        <Route path="/shared-accounts" element={<SharedAccounts />} />
        {/* 整合包仓库：列表 / 详情（版本、下载、审核状态） */}
        <Route path="/packs" element={<Packs />} />
        <Route path="/packs/:slug" element={<PackDetail />} />
        <Route path="/submissions" element={<Submissions />} />
        {/* 隐私政策（附广告/第三方服务说明） */}
        <Route path="/privacy" element={<Privacy />} />
        {/* 贡献点扫码支付（支付中心 / 落地页 / 缴费单 / 记录 / 管理） */}
        <Route path="/pay" element={<Pay />} />
        <Route path="/pay/records" element={<PayRecords />} />
        <Route path="/pay/admin" element={<PayAdmin />} />
        <Route path="/pay/charge-new" element={<PayChargeNew />} />
        <Route path="/pay/charge/:token" element={<PayCharge />} />
        <Route path="/pay/:token" element={<PayIntent />} />
        <Route path="*" element={<Home />} />
      </Routes></Suspense>
    </Layout>
  );
}

export default function App() {
  return (
    <>
      <AnnouncementPopup />
      <NotifyPermissionModal />
      <UpdateCheck />
      <Suspense fallback={<div style={{ padding: "120px 16px", textAlign: "center", color: "#8a94a6", fontSize: 14 }}>加载中…</div>}><Routes>
        {/* 独立前端子路由：不挂载主站导航栏（/gdars /gmirs 后续 CNAME 绑定子域名） */}
        <Route path="/freeze" element={<Freeze />} />
        <Route path="/gdars" element={<Gdars />} />
        <Route path="/gmirs" element={<Gmirs />} />
        {/* 支付确认页：独立布局，链接可直接分享 */}
        <Route path="/pay/confirm/:token" element={<PayConfirm />} />

        {/* 其余主站路由统一走带导航的布局 */}
        <Route path="/*" element={<MainSite />} />
      </Routes></Suspense>
    </>
  );
}
