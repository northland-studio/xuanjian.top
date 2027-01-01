/**
 * 玄剑 GIS 网页地图（/gis）
 *
 * 功能：世界/Dimension 切换、图层开关、按 bbox 按需加载、道路/城区绘制、顶点拖动、
 * Marker 提交、属性编辑、Wiki 关联、审核与版本回滚、空间搜索、等高线与地形分析、历史地图、集市地点图层。
 *
 * 资源约束：2G2H，无全图渲染、无第三方瓦片，只做矢量按需加载 + 服务端按 bbox 分页。
 * 安全约束：前端隐藏按钮不等于鉴权，所有写操作后端 requirePermission 独立校验。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/UI';
import GisMap from '../components/gis/GisMap';
import GisInspector from '../components/gis/GisInspector';
import { GisReviewPanel, GisTerrainPanel, GisHistoryPanel, GisSearchPanel } from '../components/gis/GisPanels';
import { hasPermission } from '../components/permissions/usePermissions';
import '../styles/gis.css';
import '../styles/gis-workbench.css';

const DIM_LABEL = { overworld: '主世界', nether: '下界', end: '末地', custom: '自定义' };
const STATUS_LABEL = { DRAFT: '草稿', REVIEW: '待审核', PUBLISHED: '已发布', REJECTED: '已驳回', ARCHIVED: '已归档' };
const CATEGORY_LABEL = {
    public_building: '公共建筑', housing: '住宅', shop: '商铺', industry: '工业',
    agriculture: '农业', transport: '交通', entertainment: '娱乐', government: '政府/组织', other: '其他'
};

function objectKey(o) { return `${o.type}:${o.id}`; }

function geometryCenter(geometry) {
    if (!geometry) return null;
    const pts = geometry.type === 'Point' ? [geometry.coordinates]
        : geometry.type === 'LineString' ? geometry.coordinates
            : geometry.type === 'Polygon' ? geometry.coordinates[0] : [];
    if (!pts || !pts.length) return null;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, bbox: { minX, minZ, maxX, maxZ } };
}

/* ---------------- 绘制几何校验（提交前拦截明显错误） ---------------- */
const GIS_MAX_COORD = 30000000;

function orient2d(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segCross(a, b, c, d) {
    const o1 = orient2d(a, b, c);
    const o2 = orient2d(a, b, d);
    const o3 = orient2d(c, d, a);
    const o4 = orient2d(c, d, b);
    return (o1 * o2 < 0) && (o3 * o4 < 0);
}

function ringSelfIntersects(ring) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        for (let j = i + 1; j < n; j++) {
            if (j === i || (j + 1) % n === i || j === (i + 1) % n) continue;
            const c = ring[j];
            const d = ring[(j + 1) % n];
            if (segCross(a, b, c, d)) return true;
        }
    }
    return false;
}

function validateDraftGeometry(type, geometry) {
    if (!geometry || !geometry.coordinates) return '几何数据缺失';
    let pts;
    if (type === 'road') pts = geometry.coordinates;
    else if (type === 'district') pts = geometry.coordinates[0];
    else return null;
    if (!Array.isArray(pts) || !pts.length) return '几何为空';
    for (const p of pts) {
        const x = p[0];
        const z = p[1];
        if (!Number.isFinite(x) || !Number.isFinite(z)) return '坐标数据异常';
        if (Math.abs(x) > GIS_MAX_COORD || Math.abs(z) > GIS_MAX_COORD) return '坐标超出世界边界（±30,000,000）';
    }
    if (type === 'road') {
        let len = 0;
        for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (len < 10) return `道路过短（${len.toFixed(1)} 方块，至少 10 方块）`;
        return null;
    }
    const ring = (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1])
        ? pts.slice(0, -1) : pts;
    if (ring.length < 3) return '城区至少需要 3 个顶点';
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        area += a[0] * b[1] - b[0] * a[1];
    }
    area = Math.abs(area) / 2;
    if (area < 100) return `城区面积过小（${Math.round(area)} 方块²，至少 100）`;
    if (ringSelfIntersects(ring)) return '城区边界存在自相交，请调整顶点后再完成';
    return null;
}

export default function Gis() {
    const { user } = useAuth();
    const { showToast } = useToast();
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const mapRef = useRef(null);

    const can = useMemo(() => ({
        access: hasPermission(user, 'gis.access'),
        submit: hasPermission(user, 'gis.submit'),
        roadEdit: hasPermission(user, 'gis.road.edit'),
        districtEdit: hasPermission(user, 'gis.district.edit'),
        review: hasPermission(user, 'gis.object.review'),
        admin: hasPermission(user, 'gis.admin')
    }), [user]);
    const canAnyEdit = can.roadEdit || can.districtEdit || can.submit;

    const [config, setConfig] = useState(null);
    const [allWorlds, setAllWorlds] = useState([]);
    const [worldId, setWorldId] = useState(null);
    const [dimension, setDimension] = useState('overworld');
    const [bbox, setBbox] = useState(null);
    const [zoom, setZoom] = useState(-3);
    const [objects, setObjects] = useState([]);
    const [loadingObjects, setLoadingObjects] = useState(false);
    const [truncated, setTruncated] = useState(false);
    const [limits, setLimits] = useState({ maxBboxArea: 16000000 });

    const [selected, setSelected] = useState(null);       // 当前选中（published）
    const [detail, setDetail] = useState(null);           // 详情 {object, published, working}
    const [selectedWiki, setSelectedWiki] = useState(null); // 当前对象关联的 Wiki 页面 {id, slug, title}
    const [geometryDraft, setGeometryDraft] = useState(null);
    const [vertexEdit, setVertexEdit] = useState(false);
    const [versions, setVersions] = useState([]);
    const [localObjects, setLocalObjects] = useState([]);  // 本次编辑产生的草稿（发布层还没有）

    const [drawMode, setDrawMode] = useState('none');
    const [creating, setCreating] = useState(null);        // {type, data}
    const [newForm, setNewForm] = useState(null);

    const [layers, setLayers] = useState({ blocks: true, district: true, road: true, marker: true, market: false });
    const [terrain, setTerrain] = useState({ contour: false, interval: 10, hillshade: false, missing: false });
    const [contours, setContours] = useState(null);
    const [hillshade, setHillshade] = useState(null);
    const [missingRects, setMissingRects] = useState(null);
    const [marketPlaces, setMarketPlaces] = useState([]);
    const [coverageVersion, setCoverageVersion] = useState(0);
    // 方块彩色地图（浏览器端渲染）：调色板 + 覆盖度索引 + 渲染统计
    const [palette, setPalette] = useState(null);
    const [mapIndex, setMapIndex] = useState(null);
    const [blockStats, setBlockStats] = useState(null);

    const [panel, setPanel] = useState('attr');
    const [history, setHistory] = useState(null);          // {label, objects}
    const [busy, setBusy] = useState(false);

    const currentWorld = useMemo(() => allWorlds.find((w) => w.id === Number(worldId)) || null, [allWorlds, worldId]);
    /** 当前世界/维度的数据范围（用于「定位到数据」与自动视野）；无采集数据时为 null */
    const dataBbox = useMemo(() => {
        if (!currentWorld) return null;
        const d = (currentWorld.dimensions || []).find((x) => x.dimension === dimension);
        const b = d && d.bbox;
        if (!b || !Number.isFinite(Number(b.minX)) || !Number.isFinite(Number(b.maxX))) return null;
        return { minX: Number(b.minX), minZ: Number(b.minZ), maxX: Number(b.maxX), maxZ: Number(b.maxZ) };
    }, [currentWorld, dimension]);
    const [jump, setJump] = useState({ x: '', z: '' });

    /* ---------------- 方块彩色地图：调色板 + 覆盖度索引 ---------------- */
    useEffect(() => {
        let alive = true;
        api.get('/api/gis/map/palette').then((d) => { if (alive) setPalette(d); }).catch(() => { });
        return () => { alive = false; };
    }, []);
    useEffect(() => {
        if (!worldId) { setMapIndex(null); return undefined; }
        let alive = true;
        api.get(`/api/gis/map/index?worldId=${worldId}`)
            .then((d) => { if (alive) setMapIndex(d); })
            .catch(() => { if (alive) setMapIndex(null); });
        return () => { alive = false; };
    }, [worldId, coverageVersion]);
    /** 当前维度是否有方块底图数据（chunkCount>0 才显示图层开关） */
    const mapDim = mapIndex && mapIndex.dimensions ? mapIndex.dimensions[dimension] : null;
    const blockAvailable = !!(mapDim && Number(mapDim.chunkCount) > 0);
    const blockBbox = useMemo(() => {
        const b = mapDim && mapDim.bbox;
        if (b && Number.isFinite(Number(b.minX)) && Number.isFinite(Number(b.maxX))) {
            return { minX: Number(b.minX), minZ: Number(b.minZ), maxX: Number(b.maxX), maxZ: Number(b.maxZ) };
        }
        return dataBbox || null;
    }, [mapDim, dataBbox]);
    // 有方块数据默认开启，无数据自动隐藏（符合设计文档 3.2）
    useEffect(() => {
        setLayers((l) => ({ ...l, blocks: blockAvailable }));
    }, [blockAvailable, worldId, dimension]);

    /* ---------------- 数据区域（region）聚类：默认只看最大区域 ---------------- */
    const regionList = useMemo(() => (mapDim && Array.isArray(mapDim.regions) ? mapDim.regions : []), [mapDim]);
    // 默认视野（「主城区」）：对象最多的区域 → 最早开始采集的区域（firstSeen 升序）→ chunk 更多
    const preferredRegion = useMemo(() => {
        if (!regionList.length) return null;
        return [...regionList].sort((a, b) =>
            (Number(b.objectCount) || 0) - (Number(a.objectCount) || 0) ||
            String(a.firstSeen || '9999').localeCompare(String(b.firstSeen || '9999')) ||
            b.chunkCount - a.chunkCount || a.id - b.id)[0];
    }, [regionList]);
    const preferredRegionId = preferredRegion ? preferredRegion.id : null;
    const [activeRegionId, setActiveRegionId] = useState(null);
    useEffect(() => {
        // 世界/维度/索引变化：默认选「主城区」（对象最多，其次最大区域）
        setActiveRegionId(preferredRegionId);
    }, [worldId, dimension, preferredRegionId]);
    const activeRegion = useMemo(
        () => regionList.find((r) => r.id === activeRegionId) || regionList[0] || null,
        [regionList, activeRegionId]
    );
    /** 「定位到数据」/自动视野：优先最大区域，避免一次缩放到 11 万方块 */
    const autoFitBbox = useMemo(() => {
        const b = (activeRegion && activeRegion.bbox) || (regionList[0] && regionList[0].bbox);
        if (b) return b;
        return dataBbox || null;
    }, [activeRegion, regionList, dataBbox]);
    const regionLabel = useCallback((r) => {
        const isMain = r.id === preferredRegionId;
        const name = r.districtName || (isMain ? '主城区' : `区域 ${r.id}`);
        if (r.districtName || isMain) return `${name}（${r.chunkCount} chunk）`;
        return `${name}（${r.chunkCount} chunk，X${r.centerX} Z${r.centerZ}）`;
    }, [preferredRegionId]);
    const focusRegion = useCallback((id) => {
        const r = regionList.find((x) => x.id === id);
        setActiveRegionId(id);
        if (r && mapRef.current) mapRef.current.fitBbox(r.bbox);
    }, [regionList]);
    /** 图层开关：方块/矢量 → layers，地形类 → terrain */
    const toggleLayer = useCallback((key, value) => {
        if (key === 'contour' || key === 'hillshade' || key === 'missing') {
            setTerrain((t) => ({ ...t, [key]: value }));
        } else {
            setLayers((l) => ({ ...l, [key]: value }));
        }
    }, []);
    // 首次进入有地形数据的世界/维度时，自动开启山体阴影 + 等高线 + 无数据区标记，
    // 避免用户看到「只有网格和矢量」而误以为地图不渲染（可随时在地形面板关掉）。
    const terrainAutoRef = useRef('');
    useEffect(() => {
        if (!dataBbox) return;
        const key = `${worldId}:${dimension}`;
        if (terrainAutoRef.current === key) return;
        terrainAutoRef.current = key;
        setTerrain((t) => ({ ...t, contour: true, hillshade: true, missing: true, interval: t.interval || 20 }));
    }, [dataBbox, worldId, dimension]);
    /** 可浏览世界：ACTIVE 在前，ARCHIVED/SNAPSHOT 作为只读历史世界 */
    const worlds = useMemo(() => {
        const rank = (w) => (w.status === 'ACTIVE' ? 0 : w.status === 'SNAPSHOT' ? 1 : 2);
        return [...allWorlds].sort((a, b) => rank(a) - rank(b) || Number(b.isCurrent) - Number(a.isCurrent) || a.id - b.id);
    }, [allWorlds]);
    const readOnlyWorld = !!currentWorld && currentWorld.status !== 'ACTIVE';
    const dimensions = useMemo(() => {
        const ORDER = ['overworld', 'nether', 'end', 'custom'];
        const ds = currentWorld ? currentWorld.dimensions.map((d) => d.dimension) : ['overworld'];
        const list = ds.length ? ds : ['overworld'];
        return [...list].sort((a, b) => {
            const ia = ORDER.indexOf(a); const ib = ORDER.indexOf(b);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        });
    }, [currentWorld]);

    const displayObjects = useMemo(() => {
        const map = new Map();
        for (const o of objects) map.set(objectKey(o), o);
        for (const o of localObjects) map.set(objectKey(o), o);
        return Array.from(map.values());
    }, [objects, localObjects]);

    const districtOptions = useMemo(() => displayObjects.filter((o) => o.type === 'district').map((o) => ({ id: o.id, name: o.name })), [displayObjects]);

    /* ---------------- 初始化 ---------------- */
    const loadWorlds = useCallback(async () => {
        try {
            const wl = await api.get('/api/gis/worlds');
            const list = wl.worlds || [];
            setAllWorlds(list);
            const active = list.filter((w) => w.status === 'ACTIVE');
            const preferred = active.find((w) => w.isCurrent) || active[0] || list[0] || null;
            setWorldId((prev) => (prev && list.some((w) => w.id === Number(prev)) ? prev : (preferred ? preferred.id : null)));
            if (preferred) {
                const dims = preferred.dimensions.map((d) => d.dimension);
                setDimension((prev) => (dims.includes(prev) ? prev : (dims.includes('overworld') ? 'overworld' : (dims[0] || 'overworld'))));
            }
            return list;
        } catch (e) {
            showToast(e.message || '世界列表加载失败', 'error');
            return [];
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const cfg = await api.get('/api/gis/config');
                if (!alive) return;
                setConfig(cfg);
                if (cfg.limits && cfg.limits.maxBboxArea) setLimits(cfg.limits);
                await loadWorlds();
            } catch (e) {
                showToast(e.message || 'GIS 配置加载失败', 'error');
            }
        })();
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // URL 深链：?object=marker:12 或 ?x=..&z=..&zoom=..
    useEffect(() => {
        const obj = searchParams.get('object');
        const x = searchParams.get('x');
        const z = searchParams.get('z');
        if (obj) {
            const [type, id] = obj.split(':');
            if (type && id) selectByTypeId(type, Number(id));
        } else if (x !== null && z !== null && mapRef.current) {
            mapRef.current.focusOn(Number(x), Number(z), Number(searchParams.get('zoom') || -1));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParams, worldId]);

    /* ---------------- 视野变化 → 拉对象 ---------------- */
    const onBoundsChange = useCallback((box, z) => {
        // bbox 面积上限：超出则以中心裁剪，避免“拉整个世界”
        const area = Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxZ - box.minZ);
        let next = box;
        if (area > limits.maxBboxArea) {
            const cx = (box.minX + box.maxX) / 2;
            const cz = (box.minZ + box.maxZ) / 2;
            const half = Math.sqrt(limits.maxBboxArea) / 2;
            next = { minX: cx - half, maxX: cx + half, minZ: cz - half, maxZ: cz + half };
        }
        setZoom(z);
        setBbox((prev) => {
            if (prev && Math.abs(prev.minX - next.minX) < 0.5 && Math.abs(prev.maxX - next.maxX) < 0.5
                && Math.abs(prev.minZ - next.minZ) < 0.5 && Math.abs(prev.maxZ - next.maxZ) < 0.5) return prev;
            return next;
        });
    }, [limits.maxBboxArea]);

    const bboxStr = useMemo(() => (bbox ? `${bbox.minX},${bbox.minZ},${bbox.maxX},${bbox.maxZ}` : ''), [bbox]);

    /** 地形类接口的同步计算面积有上限：把当前视野裁剪成上限内的中心区域 */
    const terrainBboxStr = useMemo(() => {
        if (!bbox) return '';
        const maxArea = limits.terrainSyncBboxArea || 262144;
        const area = Math.max(0, bbox.maxX - bbox.minX) * Math.max(0, bbox.maxZ - bbox.minZ);
        if (area <= maxArea) return bboxStr;
        const cx = (bbox.minX + bbox.maxX) / 2;
        const cz = (bbox.minZ + bbox.maxZ) / 2;
        const half = Math.sqrt(maxArea) / 2;
        return `${Math.round(cx - half)},${Math.round(cz - half)},${Math.round(cx + half)},${Math.round(cz + half)}`;
    }, [bbox, bboxStr, limits.terrainSyncBboxArea]);

    useEffect(() => {
        if (!worldId || !bbox || history) return undefined;
        let alive = true;
        const timer = setTimeout(async () => {
            setLoadingObjects(true);
            try {
                const qs = new URLSearchParams({
                    worldId, dimension, bbox: bboxStr, limit: '800', zoom: String(zoom), types: 'district,road,marker'
                });
                const d = await api.get(`/api/gis/objects?${qs}`);
                if (!alive) return;
                setObjects(d.objects || []);
                setTruncated(!!d.truncated);
            } catch (e) {
                if (alive) showToast(e.message || '对象加载失败', 'error');
            } finally {
                if (alive) setLoadingObjects(false);
            }
        }, 220);
        return () => { alive = false; clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [worldId, dimension, bboxStr, zoom, history]);

    /* ---------------- 集市地点图层 ---------------- */
    useEffect(() => {
        if (!layers.market || !currentWorld || !bbox) { setMarketPlaces([]); return undefined; }
        let alive = true;
        const timer = setTimeout(async () => {
            try {
                const qs = new URLSearchParams({
                    serverKey: currentWorld.serverKey, dimension, bbox: bboxStr, limit: '2000'
                });
                const d = await api.get(`/api/gis/market/locations?${qs}`);
                if (alive) setMarketPlaces(d.items || []);
            } catch (e) { /* 集市模块不可用时静默 */ }
        }, 260);
        return () => { alive = false; clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layers.market, currentWorld && currentWorld.serverKey, dimension, bboxStr]);

    /* ---------------- 等高线 / 无数据区 / 山体阴影 ---------------- */
    // 切换世界/维度时立刻清空上一份地形数据，避免旧图层残留一帧
    useEffect(() => { setContours(null); setHillshade(null); setMissingRects(null); }, [worldId, dimension]);

    useEffect(() => {
        if (!terrain.contour || !worldId || !bbox) { setContours(null); return undefined; }
        let alive = true;
        const timer = setTimeout(async () => {
            try {
                const qs = new URLSearchParams({
                    worldId, dimension, bbox: terrainBboxStr, interval: String(terrain.interval), zoom: String(zoom)
                });
                const d = await api.get(`/api/gis/terrain/contours?${qs}`);
                if (!alive) return;
                setContours(d);
            } catch (e) {
                if (alive) showToast(e.message || '等高线计算失败', 'error');
            }
        }, 320);
        return () => { alive = false; clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [terrain.contour, terrain.interval, worldId, dimension, terrainBboxStr, zoom]);

    // 「无数据区」独立取数：不再依赖等高线开关（等高线关闭时也能显示缺失区块）
    useEffect(() => {
        if (!terrain.missing || !worldId || !bbox) { setMissingRects(null); return undefined; }
        let alive = true;
        const timer = setTimeout(async () => {
            try {
                const qs = new URLSearchParams({ worldId, dimension, bbox: terrainBboxStr, zoom: String(zoom) });
                const d = await api.get(`/api/gis/terrain/missing?${qs}`);
                if (!alive) return;
                setMissingRects(Array.isArray(d.missingRects) ? d.missingRects : []);
            } catch (e) {
                if (alive) setMissingRects(null);
            }
        }, 300);
        return () => { alive = false; clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [terrain.missing, worldId, dimension, terrainBboxStr, zoom]);

    useEffect(() => {
        if (!terrain.hillshade || !worldId || !bbox) { setHillshade(null); return undefined; }
        let alive = true;
        const timer = setTimeout(async () => {
            try {
                const qs = new URLSearchParams({ worldId, dimension, bbox: terrainBboxStr, resolution: '2' });
                const d = await api.get(`/api/gis/terrain/hillshade?${qs}`);
                if (alive) setHillshade(d);
            } catch (e) {
                if (alive) showToast(e.message || '地形阴影计算失败', 'error');
            }
        }, 320);
        return () => { alive = false; clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [terrain.hillshade, worldId, dimension, terrainBboxStr]);

    /* ---------------- 选择对象 ---------------- */
    const selectByTypeId = useCallback(async (type, id) => {
        try {
            const d = await api.get(`/api/gis/objects/${type}/${id}`);
            const target = d.working && d.working.status !== 'ARCHIVED' && can.access ? d.working : d.object;
            setSelected(target);
            setDetail(d);
            setSelectedWiki(d.wiki || null);
            setGeometryDraft(null);
            setVertexEdit(false);
            setPanel('attr');
            loadVersions(type, id);
        } catch (e) {
            showToast(e.message || '对象详情加载失败', 'error');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [can.access]);

    const loadVersions = async (type, id) => {
        if (!can.access) { setVersions([]); return; }
        try {
            const d = await api.get(`/api/gis/objects/${type}/${id}/revisions?limit=50`);
            setVersions(d.items || []);
        } catch (e) { setVersions([]); }
    };

    const onSelect = useCallback((o) => {
        if (!o) { setSelected(null); setDetail(null); return; }
        if (o.type === 'market_place') { setSelected(o); setDetail(null); setPanel('attr'); return; }
        selectByTypeId(o.type, o.id);
    }, [selectByTypeId]);

    const focusObject = (o) => {
        const geom = o.geometry || (o.point ? { type: 'Point', coordinates: [o.point.x, o.point.z] } : (o.coordinates ? { type: 'LineString', coordinates: o.coordinates } : null));
        const c = geometryCenter(geom);
        if (c && mapRef.current) {
            if (o.type === 'marker' || o.point) mapRef.current.focusOn(c.x, c.z, 1);
            else mapRef.current.fitBbox(c.bbox);
        } else if (o.x !== undefined) {
            mapRef.current && mapRef.current.focusOn(o.x, o.z, 1);
        }
    };

    /* ---------------- 绘制 → 新建 ---------------- */
    const onDrawComplete = useCallback((type, data) => {
        if (type === 'road' || type === 'district') {
            const err = validateDraftGeometry(type, data.geometry);
            if (err) { showToast(err, 'error'); return false; }
        }
        setCreating({ type, data });
        setDrawMode('none');
        setPanel('attr');
        const base = {
            name: '', description: '', wikiPageId: '',
            category: 'other', districtType: 'district', roadType: 'road', width: 5, roadLevel: 3, isMain: false,
            color: '#5b8def', opacity: 0.25, weight: 2, submit: true
        };
        if (type === 'marker') {
            base.x = data.point.x; base.y = 64; base.z = data.point.z;
        }
        setNewForm(base);
        if (data.point && mapRef.current) mapRef.current.focusOn(data.point.x, data.point.z, mapRef.current.getMap() ? mapRef.current.getMap().getZoom() : 0);
        return true;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const saveNew = async () => {
        if (!newForm || !creating) return;
        if (!newForm.name.trim()) { showToast('请填写名称', 'error'); return; }
        setBusy(true);
        try {
            const payload = {
                worldId, dimension, name: newForm.name.trim(), description: newForm.description,
                wikiPageId: String(newForm.wikiPageId || '').trim() || null
            };
            if (creating.type === 'marker') {
                payload.category = newForm.category;
                payload.point = { x: Number(newForm.x), y: Number(newForm.y), z: Number(newForm.z) };
            } else {
                payload.geometry = creating.data.geometry;
            }
            if (creating.type === 'road') {
                payload.width = Number(newForm.width);
                payload.roadLevel = Number(newForm.roadLevel);
                payload.isMain = !!newForm.isMain;
                payload.roadType = newForm.roadType;
            }
            if (creating.type === 'district') {
                payload.districtType = newForm.districtType;
                payload.styleColor = newForm.color;
                payload.styleOpacity = Number(newForm.opacity);
                payload.styleWeight = Number(newForm.weight);
            }
            const d = await api.post(`/api/gis/objects/${creating.type}`, payload);
            let created = d.object;
            if (newForm.submit && created.status === 'DRAFT') {
                try {
                    const s = await api.post(`/api/gis/objects/${creating.type}/${created.id}/submit`, {});
                    created = s.object;
                } catch (e) { /* 保持草稿 */ }
            }
            setLocalObjects((prev) => [...prev.filter((o) => objectKey(o) !== objectKey(created)), created]);
            setCreating(null);
            setNewForm(null);
            showToast(`已创建${creating.type === 'marker' ? '标记' : creating.type === 'road' ? '道路' : '城区'}（${STATUS_LABEL[created.status] || created.status}）`, 'success');
            await selectByTypeId(creating.type, created.id);
            setCoverageVersion((v) => v + 1);
        } catch (e) {
            showToast(e.message || '创建失败', 'error');
        } finally {
            setBusy(false);
        }
    };

    /* ---------------- 编辑保存 / 审核动作 ---------------- */
    const refreshSelected = async (type, id) => {
        try {
            const d = await api.get(`/api/gis/objects/${type}/${id}`);
            const target = (d.working && d.working.status !== 'ARCHIVED' && can.access) ? d.working : d.object;
            setSelected(target);
            setDetail(d);
            setSelectedWiki(d.wiki || null);
            setLocalObjects((prev) => {
                if (!d.working || d.working.status === 'ARCHIVED') return prev;
                return [...prev.filter((o) => objectKey(o) !== objectKey(d.working)), d.working];
            });
            loadVersions(type, id);
        } catch (e) { /* ignore */ }
    };

    const saveEdit = async (payload) => {
        if (!selected || selected.type === 'market_place') return;
        setBusy(true);
        try {
            const body = { ...payload };
            if (geometryDraft) body.geometry = geometryDraft;
            await api.put(`/api/gis/objects/${selected.type}/${selected.id}`, body);
            setGeometryDraft(null);
            setVertexEdit(false);
            await refreshSelected(selected.type, selected.id);
            showToast('已保存（新版本）', 'success');
        } catch (e) {
            showToast(e.message || '保存失败', 'error');
        } finally { setBusy(false); }
    };

    const doAction = async (action, obj) => {
        const target = obj || selected;
        if (!target || target.type === 'market_place') return;
        setBusy(true);
        try {
            const base = `/api/gis/objects/${target.type}/${target.id}`;
            if (action === 'submit') await api.post(`${base}/submit`, {});
            else if (action === 'publish') await api.post(`${base}/publish`, {});
            else if (action === 'reject') {
                const note = window.prompt('驳回原因（可留空）', '');
                if (note === null) { setBusy(false); return; }
                await api.post(`${base}/reject`, { note });
            } else if (action === 'archive') {
                if (!window.confirm(`确认归档删除「${target.name}」？地图将不再显示（历史版本保留）。`)) { setBusy(false); return; }
                await api.delete(base);
                setLocalObjects((prev) => prev.filter((o) => objectKey(o) !== objectKey(target)));
                setSelected(null);
                setDetail(null);
            }
            showToast('操作成功', 'success');
            if (action !== 'archive') await refreshSelected(target.type, target.id);
            setCoverageVersion((v) => v + 1);
        } catch (e) {
            showToast(e.message || '操作失败', 'error');
        } finally { setBusy(false); }
    };

    const saveWiki = async (wikiRef) => {
        if (!selected || selected.type === 'market_place') return;
        const ref = typeof wikiRef === 'string' ? wikiRef.trim() : wikiRef;
        setBusy(true);
        try {
            await api.post(`/api/gis/objects/${selected.type}/${selected.id}/wiki`, { wikiPageId: ref === '' ? null : ref });
            await refreshSelected(selected.type, selected.id);
            showToast(ref ? 'Wiki 关联已更新' : '已解除 Wiki 关联', 'success');
        } catch (e) { showToast(e.message || 'Wiki 关联失败', 'error'); }
        finally { setBusy(false); }
    };

    const rollback = async (rev) => {
        if (!selected) return;
        if (!window.confirm(`确认回滚到 v${rev}？将生成新版本并立即发布（历史不覆盖当前）。`)) return;
        setBusy(true);
        try {
            await api.post(`/api/gis/objects/${selected.type}/${selected.id}/rollback`, { revision: rev });
            await refreshSelected(selected.type, selected.id);
            showToast(`已回滚到 v${rev}`, 'success');
        } catch (e) { showToast(e.message || '回滚失败', 'error'); }
        finally { setBusy(false); }
    };

    const loadVersion = async (rev) => {
        if (!selected) return;
        try {
            const d = await api.get(`/api/gis/objects/${selected.type}/${selected.id}/revisions/${rev}`);
            const snap = d.revision.snapshot;
            setSelected({ ...snap, type: selected.type, revision: rev, publishedRevision: snap.revision });
            setGeometryDraft(snap.geometry || null);
            showToast(`正在查看 v${rev}（只读，可回滚）`, 'info');
        } catch (e) { showToast(e.message || '版本加载失败', 'error'); }
    };

    /* ---------------- 顶点拖动 ---------------- */
    const onVertexMove = useCallback((index, point) => {
        const geom = geometryDraft || (selected && selected.geometry);
        if (!geom) return;
        let next;
        if (geom.type === 'LineString') {
            const coords = geom.coordinates.map((c) => [...c]);
            coords[index] = point;
            next = { type: 'LineString', coordinates: coords };
        } else {
            const ring = geom.coordinates[0].map((c) => [...c]);
            ring[index] = point;
            ring[ring.length - 1] = [ring[0][0], ring[0][1]];
            next = { type: 'Polygon', coordinates: [ring] };
        }
        setGeometryDraft(next);
    }, [geometryDraft, selected]);

    /* ---------------- 历史视图 ---------------- */
    const enterSnapshotView = (snap, list) => {
        setHistory({ label: `快照：${snap.name}（${snap.capturedAt}）`, objects: list });
        setObjects(list);
    };
    const enterTimeView = (asOf, list) => {
        setHistory({ label: `历史时间：${asOf}`, objects: list });
        setObjects(list);
    };
    const exitHistory = () => {
        setHistory(null);
        // bbox 换成新对象触发按需重新加载当前发布层
        setBbox((b) => (b ? { ...b } : b));
    };
    const doJump = () => {
        const x = Number(jump.x);
        const z = Number(jump.z);
        if (!Number.isFinite(x) || !Number.isFinite(z)) {
            showToast('请输入有效的 X / Z 坐标', 'error');
            return;
        }
        if (mapRef.current) mapRef.current.focusOn(x, z, 1);
    };

    // 工作台吃满「站点导航下方」的可用高度：导航是 sticky，高度随断点/字体变化，需实测
    const [navH, setNavH] = useState(64);
    useEffect(() => {
        const el = document.querySelector('.navbar');
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const sync = () => setNavH(Math.round(el.getBoundingClientRect().height) || 64);
        sync();
        const ro = new ResizeObserver(sync);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // 左侧图层栏折叠 / 顶部工具菜单 / 右侧抽屉
    const [railOpen, setRailOpen] = useState(true);
    const [legendOpen, setLegendOpen] = useState(true);
    const [menu, setMenu] = useState(null);
    const drawer = panel === 'attr' ? null : panel;

    const panelTabs = [
        { key: 'attr', label: '属性', show: true },
        { key: 'terrain', label: '地形', show: true },
        { key: 'search', label: '搜索', show: true },
        { key: 'review', label: '审核', show: can.review },
        { key: 'history', label: '历史', show: can.access }
    ].filter((t) => t.show);

    const drawButtons = [
        { mode: 'road', label: '绘制道路', show: can.roadEdit && !readOnlyWorld && !!worldId },
        { mode: 'district', label: '绘制城区', show: can.districtEdit && !readOnlyWorld && !!worldId },
        { mode: 'marker', label: '添加标记', show: can.submit && !readOnlyWorld && !!worldId }
    ].filter((b) => b.show);

    const currentObjectsCount = displayObjects.length;

    const LAYER_ROWS = [
        { key: 'blocks', label: 'Mc 方块地图', hint: '浏览器端实时渲染的地表方块' },
        { key: 'district', label: '城区边界' },
        { key: 'road', label: '道路' },
        { key: 'marker', label: '地点标记' },
        { key: 'market', label: '集市地点' },
        { key: 'contour', label: '等高线' },
        { key: 'hillshade', label: '地形阴影' },
        { key: 'missing', label: '无数据区' }
    ];
    const layerOn = (k) => (k === 'contour' || k === 'hillshade' || k === 'missing' ? !!terrain[k] : !!layers[k]);
    const toggleAnyLayer = (k, v) => toggleLayer(k, v);
    // 全部图层开关只统计当前可用的图层（无方块数据的维度不参与判定）
    const availableLayerRows = LAYER_ROWS.filter((r) => !(r.key === 'blocks' && !blockAvailable));

    return (
        <div className="gwb" style={{ height: `calc(100dvh - ${navH}px)` }}>
            <div className="gwb-toolbar">
                <button className={`gwb-icon ${railOpen ? 'is-on' : ''}`} title={railOpen ? '收起图层栏' : '展开图层栏'}
                    onClick={() => setRailOpen((v) => !v)} aria-label="图层栏">▤</button>
                <span className="gwb-brand">玄剑 GIS</span>

                {menu && <div className="gwb-menu-mask" onClick={() => setMenu(null)} />}

                {/* 编辑 */}
                <div className="gwb-tb-group">
                    <button className={`gwb-tb ${menu === 'edit' ? 'is-open' : ''} ${drawMode !== 'none' ? 'is-drawing' : ''}`}
                        onClick={() => setMenu(menu === 'edit' ? null : 'edit')}>编辑 ▾</button>
                    {menu === 'edit' && (
                        <div className="gwb-menu">
                            <div className="gwb-menu-title">绘制</div>
                            {drawButtons.length === 0 && <div className="gwb-menu-empty">当前账号无绘制权限</div>}
                            {drawButtons.map((b) => (
                                <button key={b.mode} className={`gwb-menu-item ${drawMode === b.mode ? 'is-active' : ''}`}
                                    onClick={() => {
                                        setMenu(null);
                                        if (drawMode === b.mode) { setDrawMode('none'); mapRef.current && mapRef.current.cancelDraft(); return; }
                                        setDrawMode(b.mode); setCreating(null); setNewForm(null);
                                    }}>
                                    {b.label}{drawMode === b.mode ? ' · 进行中' : ''}
                                </button>
                            ))}
                            {drawMode !== 'none' && (
                                <>
                                    <div className="gwb-menu-sep" />
                                    <button className="gwb-menu-item" onClick={() => { setMenu(null); mapRef.current && mapRef.current.undoDraft(); }}>撤销上一个点</button>
                                    <button className="gwb-menu-item" onClick={() => { setMenu(null); mapRef.current && mapRef.current.cancelDraft(); setDrawMode('none'); }}>取消绘制</button>
                                </>
                            )}
                            {selected && selected.geometry && (
                                <>
                                    <div className="gwb-menu-sep" />
                                    <button className="gwb-menu-item" onClick={() => {
                                        setMenu(null);
                                        const v = !vertexEdit;
                                        setVertexEdit(v);
                                        if (v && !geometryDraft) setGeometryDraft(JSON.parse(JSON.stringify(selected.geometry)));
                                    }}>{vertexEdit ? '退出顶点编辑' : '编辑顶点'}</button>
                                </>
                            )}
                            <div className="gwb-menu-hint">双击结束绘制 · Esc 取消</div>
                        </div>
                    )}
                </div>

                {/* 选择 */}
                <div className="gwb-tb-group">
                    <button className={`gwb-tb ${menu === 'select' ? 'is-open' : ''} ${selected ? 'is-active' : ''}`}
                        onClick={() => setMenu(menu === 'select' ? null : 'select')}>选择 ▾</button>
                    {menu === 'select' && (
                        <div className="gwb-menu">
                            <div className="gwb-menu-title">检索</div>
                            <button className="gwb-menu-item" onClick={() => { setMenu(null); setPanel('search'); }}>按名称搜索…</button>
                            <button className="gwb-menu-item" disabled={!selected} onClick={() => { setMenu(null); if (selected) focusObject(selected); }}>定位当前选中</button>
                            <div className="gwb-menu-sep" />
                            <button className="gwb-menu-item" disabled={!selected} onClick={() => { setMenu(null); setSelected(null); setDetail(null); }}>清除选择</button>
                            <div className="gwb-menu-hint">单击地图对象即选中，属性在右侧浮层</div>
                        </div>
                    )}
                </div>

                {/* 分析 */}
                <div className="gwb-tb-group">
                    <button className={`gwb-tb ${menu === 'analyze' ? 'is-open' : ''} ${(terrain.contour || terrain.hillshade || terrain.missing) ? 'is-active' : ''}`}
                        onClick={() => setMenu(menu === 'analyze' ? null : 'analyze')}>分析 ▾</button>
                    {menu === 'analyze' && (
                        <div className="gwb-menu">
                            <div className="gwb-menu-title">地表图层</div>
                            {[['contour', '等高线'], ['hillshade', '山体阴影'], ['missing', '标记无数据区']].map(([k, label]) => (
                                <button key={k} className={`gwb-menu-item ${terrain[k] ? 'is-checked' : ''}`}
                                    onClick={() => { setMenu(null); setTerrain((t) => ({ ...t, [k]: !t[k] })); }}>
                                    {terrain[k] ? '✓ ' : '　'}{label}
                                </button>
                            ))}
                            <div className="gwb-menu-sep" />
                            <button className="gwb-menu-item" onClick={() => { setMenu(null); setPanel('terrain'); }}>地形面板（剖面 / 坡度 / 统计）</button>
                            {can.access && <button className="gwb-menu-item" onClick={() => { setMenu(null); setPanel('history'); }}>历史快照与对比</button>}
                            {can.review && <button className="gwb-menu-item" onClick={() => { setMenu(null); setPanel('review'); }}>审核队列</button>}
                        </div>
                    )}
                </div>

                {/* 视图 */}
                <div className="gwb-tb-group">
                    <button className={`gwb-tb ${menu === 'view' ? 'is-open' : ''}`} onClick={() => setMenu(menu === 'view' ? null : 'view')}>视图 ▾</button>
                    {menu === 'view' && (
                        <div className="gwb-menu gwb-menu-wide">
                            <div className="gwb-menu-title">视野</div>
                            <button className="gwb-menu-item" disabled={!autoFitBbox}
                                onClick={() => { setMenu(null); if (autoFitBbox && mapRef.current) mapRef.current.fitBbox(autoFitBbox); }}>
                                定位到数据范围
                            </button>
                            {regionList.length > 1 && (
                                <>
                                    <div className="gwb-menu-title">数据区域</div>
                                    {regionList.map((r) => (
                                        <button key={r.id} className={`gwb-menu-item ${activeRegionId === r.id ? 'is-checked' : ''}`}
                                            onClick={() => { setMenu(null); focusRegion(r.id); }}>
                                            {activeRegionId === r.id ? '✓ ' : '　'}{regionLabel(r)}
                                        </button>
                                    ))}
                                </>
                            )}
                            <div className="gwb-menu-title">坐标跳转</div>
                            <div className="gwb-jump">
                                <input className="gwb-input" type="number" placeholder="X" value={jump.x}
                                    onChange={(e) => setJump((j) => ({ ...j, x: e.target.value }))} />
                                <input className="gwb-input" type="number" placeholder="Z" value={jump.z}
                                    onChange={(e) => setJump((j) => ({ ...j, z: e.target.value }))} />
                                <button className="gwb-menu-btn" onClick={() => { setMenu(null); doJump(); }}>跳转</button>
                            </div>
                            <div className="gwb-menu-sep" />
                            <button className="gwb-menu-item" onClick={() => {
                                setMenu(null);
                                const rows = availableLayerRows;
                                const allOn = rows.length > 0 && rows.every((r) => layerOn(r.key));
                                rows.forEach((r) => toggleAnyLayer(r.key, !allOn));
                            }}>{(availableLayerRows.length > 0 && availableLayerRows.every((r) => layerOn(r.key))) ? '隐藏全部图层' : '显示全部图层'}</button>
                            {can.admin && <button className="gwb-menu-item" onClick={() => { setMenu(null); navigate('/admin#gis'); }}>GIS 管理（在管理后台）</button>}
                        </div>
                    )}
                </div>

                <div className="gwb-tb-spacer" />

                {history && (
                    <button className="gwb-chip gwb-chip-alert" onClick={exitHistory}>历史视图 · 返回当前</button>
                )}
                {readOnlyWorld && <span className="gwb-chip">只读世界</span>}
                {user && !can.access && <span className="gwb-chip">只读模式</span>}
                {!user && <Link className="gwb-chip gwb-chip-link" to="/login">登录后可编辑</Link>}
                <span className="gwb-readout">{loadingObjects ? '加载中…' : `${currentObjectsCount} 对象`}{truncated ? ' · 已截断' : ''}</span>
            </div>

            <div className="gwb-main">
                <aside className={`gwb-rail ${railOpen ? '' : 'is-collapsed'}`}>
                    {railOpen ? (
                        <>
                            <section className="gwb-sec">
                                <div className="gwb-sec-head">内容</div>
                                <label className="gwb-field">
                                    <span>世界</span>
                                    <select className="gwb-select" value={worldId || ''} onChange={(e) => {
                                        setWorldId(Number(e.target.value));
                                        setSelected(null); setDetail(null); setHistory(null);
                                        const w = worlds.find((x) => x.id === Number(e.target.value));
                                        const dims = w ? w.dimensions.map((d) => d.dimension) : ['overworld'];
                                        setDimension(dims.includes(dimension) ? dimension : (dims.includes('overworld') ? 'overworld' : dims[0]));
                                    }}>
                                        {allWorlds.length === 0 && <option value="">（未注册世界）</option>}
                                        {worlds.map((w) => (
                                            <option key={w.id} value={w.id}>
                                                {w.serverName} · {w.worldKey}
                                                {w.status === 'ACTIVE' ? (w.isCurrent ? '（当前）' : '') : `（${w.status === 'ARCHIVED' ? '已归档' : '快照'}）`}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className="gwb-field">
                                    <span>维度</span>
                                    <select className="gwb-select" value={dimension}
                                        onChange={(e) => { setDimension(e.target.value); setSelected(null); setDetail(null); setHistory(null); }}>
                                        {dimensions.map((d) => <option key={d} value={d}>{DIM_LABEL[d] || d}</option>)}
                                    </select>
                                </label>
                                {regionList.length > 0 && (
                                    <label className="gwb-field">
                                        <span>区域</span>
                                        <select className="gwb-select" value={activeRegionId || ''}
                                            title={regionList.length > 1 ? '已采集多个数据区域，切换查看' : '当前维度的数据区域'}
                                            onChange={(e) => focusRegion(Number(e.target.value))}>
                                            {regionList.map((r) => <option key={r.id} value={r.id}>{regionLabel(r)}</option>)}
                                        </select>
                                    </label>
                                )}
                            </section>

                            <section className="gwb-sec">
                                <div className="gwb-sec-head">图层</div>
                                {LAYER_ROWS.map((row) => (
                                    <label key={row.key} className={`gwb-layer ${row.key === 'blocks' && !blockAvailable ? 'is-disabled' : ''}`}>
                                        <input type="checkbox" checked={row.key === 'blocks' && !blockAvailable ? false : layerOn(row.key)}
                                            disabled={row.key === 'blocks' && !blockAvailable}
                                            onChange={(e) => toggleAnyLayer(row.key, e.target.checked)} />
                                        <span className="gwb-layer-label">{row.label}</span>
                                        {row.key === 'blocks' && !blockAvailable && <span className="gwb-layer-note">无数据</span>}
                                    </label>
                                ))}
                            </section>

                            <section className="gwb-sec">
                                <button type="button" className="gwb-sec-head gwb-sec-toggle"
                                    aria-expanded={legendOpen} onClick={() => setLegendOpen((v) => !v)}>
                                    <span>图例</span>
                                    <span className="gwb-sec-caret">{legendOpen ? '−' : '+'}</span>
                                </button>
                                {legendOpen && (
                                    <div className="gwb-legend">
                                        <span><i style={{ background: '#5b8def' }} />城区</span>
                                        <span><i style={{ background: '#8ecae6' }} />道路</span>
                                        <span><i style={{ background: '#ffb703' }} />主干道</span>
                                        <span><i style={{ background: '#ff5d8f' }} />标记</span>
                                        <span><i style={{ background: '#ffd166' }} />集市地点</span>
                                        <span><i className="is-outline" />无数据区</span>
                                    </div>
                                )}
                            </section>

                            <section className="gwb-sec">
                                <div className="gwb-sec-head">数据</div>
                                {mapDim && (
                                    <div className="gwb-kv"><span>已采集</span><b>{mapDim.chunkCount} chunk</b></div>
                                )}
                                {mapDim && (
                                    <div className="gwb-kv"><span>彩色 / 兜底</span><b>{mapDim.surfaceChunks} / {mapDim.fallbackChunks}</b></div>
                                )}
                                {blockAvailable && blockStats && (
                                    <div className="gwb-kv"><span>底图 tile</span><b>{blockStats.tiles} · 请求 {blockStats.requests}</b></div>
                                )}
                                {regionList.length > 1 && (
                                    <div className="gwb-kv"><span>数据区域</span><b>{regionList.length} 个</b></div>
                                )}
                                {!user && (
                                    <div className="gwb-hint">
                                        玄剑 GIS：城区、道路、地点标记、地形与历史版本。未登录可浏览已发布图层；登录成员可提交地点标记（需审核）；GIS 编辑员可绘制道路与城区。
                                    </div>
                                )}
                            </section>
                        </>
                    ) : (
                        <div className="gwb-rail-icons">
                            <button title="内容（世界 / 维度 / 区域）" onClick={() => setRailOpen(true)}>◎</button>
                            <button title="图层" onClick={() => setRailOpen(true)}>▤</button>
                            <button title="图例与数据" onClick={() => setRailOpen(true)}>◫</button>
                        </div>
                    )}
                </aside>

                <div className="gwb-canvas">
                    <GisMap
                        ref={mapRef}
                        worldId={worldId}
                        dimension={dimension}
                        objects={history ? history.objects : displayObjects}
                        showLayers={{ ...layers, contour: terrain.contour, hillshade: terrain.hillshade, missing: terrain.missing }}
                        onBoundsChange={onBoundsChange}
                        blockMap={{ enabled: layers.blocks && blockAvailable, worldId, dimension, palette, dataBbox: blockBbox }}
                        blockAvailable={blockAvailable}
                        onToggleLayer={toggleLayer}
                        onBlockStats={setBlockStats}
                        selectedKey={selected && selected.type !== 'market_place' ? objectKey(selected) : null}
                        onSelect={onSelect}
                        drawMode={drawMode}
                        onDrawComplete={onDrawComplete}
                        draftKey={`gis_draft_${worldId || 0}_${dimension}_${drawMode}`}
                        editTarget={selected && selected.type !== 'market_place' && selected.geometry ? { type: selected.type, geometry: geometryDraft || selected.geometry } : null}
                        editableVertices={vertexEdit && !!geometryDraft}
                        onVertexMove={onVertexMove}
                        contours={contours}
                        hillshade={hillshade}
                        missingRects={terrain.missing ? missingRects : null}
                        marketPlaces={marketPlaces}
                        historyMode={!!history}
                        autoFitBbox={autoFitBbox}
                        height="100%"
                        zoomLabel={`缩放 ${zoom}`}
                    />

                    <div className="gwb-status">
                        <span>{`缩放 ${zoom}`}</span>
                        <span>{bbox ? `X ${Math.round(bbox.minX)}~${Math.round(bbox.maxX)} · Z ${Math.round(bbox.minZ)}~${Math.round(bbox.maxZ)}` : ''}</span>
                        <span>{loadingObjects ? '加载中…' : `${currentObjectsCount} 个对象`}{truncated ? '（已截断，请放大）' : ''}</span>
                        {mapDim && <span>{`${mapDim.chunkCount} chunk（彩色 ${mapDim.surfaceChunks} / 兜底 ${mapDim.fallbackChunks}）`}</span>}
                        {blockAvailable && blockStats && (
                            <span>{`底图 tile ${blockStats.tiles} · 缓存命中 ${blockStats.cacheHits} · ${blockStats.paintMs ?? blockStats.lastMs}ms`}</span>
                        )}
                        <span className="gwb-status-hint">滚轮缩放 · 拖动平移 · 双击结束 · Esc 取消</span>
                        {history && <span className="gwb-status-alert">{history.label}</span>}
                    </div>

                    {allWorlds.length > 0 && !allWorlds.some((w) => w.status === 'ACTIVE') && (
                        <div className="gwb-banner">
                            <b>当前没有 ACTIVE 世界。</b>已注册世界均为归档/快照：地图只读；Minecraft 客户端进入本地模式（上传被禁止）。
                            {can.admin && <button className="gwb-menu-btn" onClick={() => navigate('/admin#gis')}>去启用世界</button>}
                        </div>
                    )}
                    {allWorlds.length === 0 && (
                        <div className="gwb-banner">
                            尚未注册任何 GIS 世界。
                            {can.admin
                                ? <button className="gwb-menu-btn" onClick={() => navigate('/admin#gis')}>去注册服务器与世界</button>
                                : <span>请联系 GIS 管理员。</span>}
                        </div>
                    )}
                    {allWorlds.length > 0 && !history && !loadingObjects && currentObjectsCount === 0 && dataBbox && (
                        <div className="gwb-banner">
                            <b>当前视野内没有对象。</b>
                            {regionList.length > 1
                                ? <>已采集 {regionList.length} 个区域，当前第 {regionList.findIndex((r) => r.id === (activeRegion && activeRegion.id)) + 1} 个（{activeRegion && (activeRegion.districtName || (activeRegion.id === preferredRegionId ? '主城区' : `区域 ${activeRegion.id}`))}，{activeRegion ? activeRegion.chunkCount : 0} chunk）。</>
                                : <>数据范围 X {autoFitBbox ? autoFitBbox.minX : dataBbox.minX}~{autoFitBbox ? autoFitBbox.maxX : dataBbox.maxX} / Z {autoFitBbox ? autoFitBbox.minZ : dataBbox.minZ}~{autoFitBbox ? autoFitBbox.maxZ : dataBbox.maxZ}。</>}
                            <button className="gwb-menu-btn" onClick={() => autoFitBbox && mapRef.current && mapRef.current.fitBbox(autoFitBbox)}>定位到数据</button>
                        </div>
                    )}

                    {(selected || (creating && newForm)) && (
                        <aside className="gwb-inspector">
                            {creating && newForm ? (
                                <div className="gwb-insp-head">
                                    <span>新建{creating.type === 'marker' ? '地点标记' : creating.type === 'road' ? '道路' : '城区'}</span>
                                    <button className="gwb-icon" onClick={() => { setCreating(null); setNewForm(null); }} aria-label="关闭">×</button>
                                </div>
                            ) : null}
                            <div className="gwb-insp-body">
                                {creating && newForm ? (
                                    <div className="gwb-form">
                                        <div className="gwb-field-block">
                                            <label>名称 *</label>
                                            <input className="gwb-input gwb-input-full" value={newForm.name} maxLength={60} onChange={(e) => setNewForm({ ...newForm, name: e.target.value })} />
                                        </div>
                                        {creating.type === 'marker' && (
                                            <>
                                                <div className="gwb-field-block">
                                                    <label>分类</label>
                                                    <select className="gwb-select gwb-input-full" value={newForm.category} onChange={(e) => setNewForm({ ...newForm, category: e.target.value })}>
                                                        {(config ? config.markerCategories : []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                                                    </select>
                                                </div>
                                                <div className="gwb-row3">
                                                    <div><label>X</label><input className="gwb-input" type="number" value={newForm.x} onChange={(e) => setNewForm({ ...newForm, x: e.target.value })} /></div>
                                                    <div><label>Y</label><input className="gwb-input" type="number" value={newForm.y} onChange={(e) => setNewForm({ ...newForm, y: e.target.value })} /></div>
                                                    <div><label>Z</label><input className="gwb-input" type="number" value={newForm.z} onChange={(e) => setNewForm({ ...newForm, z: e.target.value })} /></div>
                                                </div>
                                            </>
                                        )}
                                        {creating.type === 'road' && (
                                            <div className="gwb-row2">
                                                <div><label>宽度</label><input className="gwb-input" type="number" min="1" max="64" value={newForm.width} onChange={(e) => setNewForm({ ...newForm, width: e.target.value })} /></div>
                                                <div><label>等级</label>
                                                    <select className="gwb-select" value={newForm.roadLevel} onChange={(e) => setNewForm({ ...newForm, roadLevel: e.target.value })}>
                                                        {[1, 2, 3, 4, 5].map((l) => <option key={l} value={l}>{l} 级</option>)}
                                                    </select>
                                                </div>
                                            </div>
                                        )}
                                        {creating.type === 'district' && (
                                            <div className="gwb-row2">
                                                <div><label>颜色</label><input className="gwb-input" type="color" value={newForm.color} onChange={(e) => setNewForm({ ...newForm, color: e.target.value })} /></div>
                                                <div><label>透明度</label><input className="gwb-input" type="number" step="0.05" min="0" max="1" value={newForm.opacity} onChange={(e) => setNewForm({ ...newForm, opacity: e.target.value })} /></div>
                                            </div>
                                        )}
                                        <div className="gwb-field-block">
                                            <label>描述</label>
                                            <textarea className="gwb-input gwb-input-full" rows={3} value={newForm.description} onChange={(e) => setNewForm({ ...newForm, description: e.target.value })} />
                                        </div>
                                        <div className="gwb-field-block">
                                            <label>关联 Wiki 页面（页面 slug / ID / 页面链接，可空）</label>
                                            <input className="gwb-input gwb-input-full" type="text" value={newForm.wikiPageId} placeholder="例如 spawn-town 或 /wiki/spawn-town" onChange={(e) => setNewForm({ ...newForm, wikiPageId: e.target.value })} />
                                        </div>
                                        <label className="gwb-check">
                                            <input type="checkbox" checked={!!newForm.submit} onChange={(e) => setNewForm({ ...newForm, submit: e.target.checked })} />
                                            创建后直接提交审核
                                        </label>
                                        <button className="gwb-primary" disabled={busy} onClick={saveNew}>保存</button>
                                        {!canAnyEdit && <div className="gwb-warn">当前账号无 GIS 编辑权限，保存会被后端拒绝。</div>}
                                    </div>
                                ) : (
                                    <GisInspector
                                        object={selected}
                                        wikiInfo={selectedWiki}
                                        geometryDraft={geometryDraft}
                                        categories={config ? config.markerCategories : []}
                                        districts={districtOptions}
                                        canEdit={can.access && (selected && selected.type !== 'market_place')}
                                        canReview={can.review}
                                        canAdmin={can.admin}
                                        busy={busy}
                                        versions={versions}
                                        vertexEdit={vertexEdit}
                                        onToggleVertexEdit={(v) => { setVertexEdit(v); if (v && selected && selected.geometry && !geometryDraft) setGeometryDraft(JSON.parse(JSON.stringify(selected.geometry))); }}
                                        onGeometryReset={() => { setGeometryDraft(null); setVertexEdit(false); }}
                                        onSave={saveEdit}
                                        onAction={doAction}
                                        onWiki={saveWiki}
                                        onClose={() => { setSelected(null); setDetail(null); }}
                                        onFocus={focusObject}
                                        onLoadVersion={loadVersion}
                                        onRollback={rollback}
                                    />
                                )}
                            </div>
                        </aside>
                    )}
                </div>

                {drawer && (
                    <aside className="gwb-drawer">
                        <div className="gwb-drawer-head">
                            <span>{({ terrain: '地形', search: '搜索', review: '审核队列', history: '历史' })[drawer] || ''}</span>
                            <button className="gwb-icon" onClick={() => setPanel('attr')} aria-label="关闭">×</button>
                        </div>
                        <div className="gwb-drawer-body">
                            {drawer === 'terrain' && (
                                <GisTerrainPanel
                                    worldId={worldId}
                                    dimension={dimension}
                                    bbox={bbox}
                                    settings={terrain}
                                    onChange={setTerrain}
                                    refreshKey={coverageVersion}
                                />
                            )}
                            {drawer === 'search' && (
                                <GisSearchPanel worldId={worldId} dimension={dimension} bbox={bbox} onPick={(o) => { onSelect(o); focusObject(o); }} />
                            )}
                            {drawer === 'review' && can.review && (
                                <GisReviewPanel
                                    worldId={worldId}
                                    busy={busy}
                                    version={coverageVersion}
                                    onSelect={(o) => { onSelect(o); focusObject(o); }}
                                    onAction={(action, o) => doAction(action, o)}
                                />
                            )}
                            {drawer === 'history' && can.access && (
                                <GisHistoryPanel
                                    worldId={worldId}
                                    dimension={dimension}
                                    bbox={bbox}
                                    canAdmin={can.admin}
                                    version={coverageVersion}
                                    onSnapshotView={enterSnapshotView}
                                    onTimeView={enterTimeView}
                                    onExit={exitHistory}
                                    onFocusBbox={() => {
                                        const list = (history && history.objects) || [];
                                        const boxes = list.map((o) => geometryCenter(o.geometry || (o.point ? { type: 'Point', coordinates: [o.point.x, o.point.z] } : null))).filter(Boolean);
                                        if (!boxes.length || !mapRef.current) return;
                                        const box = {
                                            minX: Math.min(...boxes.map((b) => b.bbox.minX)),
                                            minZ: Math.min(...boxes.map((b) => b.bbox.minZ)),
                                            maxX: Math.max(...boxes.map((b) => b.bbox.maxX)),
                                            maxZ: Math.max(...boxes.map((b) => b.bbox.maxZ))
                                        };
                                        mapRef.current.fitBbox(box);
                                    }}
                                />
                            )}
                        </div>
                    </aside>
                )}
            </div>
        </div>
    );
}
