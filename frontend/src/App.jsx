import { Routes, Route } from 'react-router-dom';
import Layout from './components/Layout';
import AnnouncementPopup from './components/AnnouncementPopup';
import UpdateCheck from './components/UpdateCheck';
import Home from './pages/Home';
import Login from './pages/Login';
import Register from './pages/Register';
import Settings from './pages/Settings';
import Profile from './pages/Profile';
import ContentList from './pages/ContentList';
import PostDetail from './pages/PostDetail';
import Editor from './pages/Editor';
import Shop from './pages/Shop';
import Rankings from './pages/Rankings';
import Team from './pages/Team';
import Social from './pages/Social';
import Notifications from './pages/Notifications';
import Checkin from './pages/Checkin';
import Claims from './pages/Claims';
import Inventory from './pages/Inventory';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Admin from './pages/Admin';
import Tasks from './pages/Tasks';
import Following from './pages/Following';
import Trade from './pages/Trade';
import Economics from './pages/Economics';
import StockIndex from './pages/StockIndex';
import Donation from './pages/Donation';
import Mods from './pages/Mods';
import Projections from './pages/Projections';
import Packs from './pages/Packs';
import PackDetail from './pages/PackDetail';
import Submissions from './pages/Submissions';
import Freeze from './pages/Freeze';
import Gdars from './pages/Gdars';
import Gmirs from './pages/Gmirs';
import PayConfirm from './pages/PayConfirm';
import Pay from './pages/Pay';
import PayIntent from './pages/PayIntent';
import PayCharge from './pages/PayCharge';
import PayChargeNew from './pages/PayChargeNew';
import PayRecords from './pages/PayRecords';
import PayAdmin from './pages/PayAdmin';
import ChatPage from './pages/ChatPage';
import Wiki from './pages/Wiki';
import WikiPage from './pages/WikiPage';
import WikiCategory from './pages/WikiCategory';
import WikiSearch from './pages/WikiSearch';
import WikiEditor from './pages/WikiEditor';
import MySubmissions from './pages/MySubmissions';
import WikiHistory from './pages/WikiHistory';
import Privacy from './pages/Privacy';
import Market from './pages/Market';
import MarketStore from './pages/MarketStore';
import MarketProduct from './pages/MarketProduct';
import MarketMap from './pages/MarketMap';
import MarketOrders from './pages/MarketOrders';
import MarketMerchant from './pages/MarketMerchant';
import Gis from './pages/Gis';
import GisErrorBoundary from './components/gis/GisErrorBoundary';

// 主站路由：统一包裹在 Layout（含主站导航/页脚）内
function MainSite() {
  return (
    <Layout>
      <Routes>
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
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/:userId" element={<ChatPage />} />
        <Route path="/projections" element={<Projections />} />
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
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <>
      <AnnouncementPopup />
      <UpdateCheck />
      <Routes>
        {/* 独立前端子路由：不挂载主站导航栏（/gdars /gmirs 后续 CNAME 绑定子域名） */}
        <Route path="/freeze" element={<Freeze />} />
        <Route path="/gdars" element={<Gdars />} />
        <Route path="/gmirs" element={<Gmirs />} />
        {/* 支付确认页：独立布局，链接可直接分享 */}
        <Route path="/pay/confirm/:token" element={<PayConfirm />} />

        {/* 其余主站路由统一走带导航的布局 */}
        <Route path="/*" element={<MainSite />} />
      </Routes>
    </>
  );
}
