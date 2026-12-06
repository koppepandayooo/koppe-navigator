'use strict';

// ===== 外部サービス =====
const VALHALLA = 'https://valhalla1.openstreetmap.de';
const PHOTON = 'https://photon.komoot.io/api/';
const GSI_SEARCH = 'https://msearch.gsi.go.jp/address-search/AddressSearch';
const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';

// ===== 設定 =====
const DEFAULTS = { theme: 'auto', vehicle: '1', speed: 30, primary: '0.15', hills: '0.5', turns: '0', avoidTwoStage: true, voice: true, voiceType: 'zundamon', showPois: true };
const settings = Object.assign({}, DEFAULTS, load('settings', {}));
function load(k, d) { try { return JSON.parse(localStorage.getItem('gt.' + k)) ?? d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem('gt.' + k, JSON.stringify(v)); } catch {} }

// ===== DOM =====
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) e.append(c);
  return e;
};
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), ms);
}
const fmtDist = (m) => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.round(m / 10) * 10 + ' m';
const fmtTime = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ===== 地図 =====
// OpenFreeMap（OpenStreetMap のベクトル地図）を日本語表示にして、店などのアイコンを消して使う
const ll = (p) => [p[1], p[0]];             // [lat, lon] → MapLibre の [lng, lat]
const lineFeature = (pts, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: pts.map(ll) } });
const fc = (features) => ({ type: 'FeatureCollection', features });

const map = new maplibregl.Map({
  container: 'map', center: [139.767, 35.681], zoom: 13, maxZoom: 19,
  style: { version: 8, sources: {}, layers: [] }, attributionControl: false,
});
const isDesktop = matchMedia('(hover: hover) and (pointer: fine)').matches;
// 出典（OpenStreetMap のライセンスと、ルート検索のサーバー FOSSGIS の利用規約で決まっている書き方）: 協力者・ODbL・間違いを報告するリンク
const OSM_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> 協力者'
  + '（<a href="https://opendatacommons.org/licenses/odbl/" target="_blank" rel="noopener">ODbL</a>）'
  + ' ・ <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">地図の間違いを報告</a>';
map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: OSM_ATTRIBUTION }), isDesktop ? 'bottom-right' : 'bottom-left');
if (isDesktop) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.dragRotate.disable();
map.touchZoomRotate.disableRotation();

// 自前で描くもの（スタイルを切り替えても描き直せるように、データはここに持っておく）
const overlay = { alts: fc([]), route: fc([]), walk: fc([]), gpx: fc([]), dragLine: fc([]), pois: fc([]), backRoute: fc([]), meAcc: fc([]) };
function setOverlay(name, data) {
  overlay[name] = data;
  map.getSource(name)?.setData(data);
}
// 歩いているときだけ、店・寺社・公園などの名前を出す
var poiOn = false; // var: スタイルの読み込み（addOverlays）から先に呼ばれても使えるように
function setPoiVisible(on) {
  poiOn = on;
  for (const l of map.getStyle()?.layers || []) if (/^poi_r/.test(l.id)) map.setLayoutProperty(l.id, 'visibility', on ? 'visible' : 'none');
}
function addOverlays() {
  setPoiVisible(poiOn); // スタイルを読み直したとき（昼夜の切り替えなど）も今の状態に
  for (const [name, data] of Object.entries(overlay)) if (!map.getSource(name)) map.addSource(name, { type: 'geojson', data });
  map.addLayer({ id: 'me-acc', type: 'fill', source: 'meAcc', paint: { 'fill-color': '#1e88e5', 'fill-opacity': 0.12, 'fill-outline-color': '#1e88e5' } });
  map.addLayer({ id: 'alts', type: 'line', source: 'alts', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#9aa8a0', 'line-width': 6, 'line-opacity': 0.85 } });
  // 読み込んだ GPX の線（ルートと比べられるように、細い紫の線で下に敷く）
  map.addLayer({ id: 'gpx', type: 'line', source: 'gpx', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#8e44ad', 'line-width': 3, 'line-opacity': 0.55 } });
  // 原付を停めてから歩くところ（点線）
  map.addLayer({ id: 'walk', type: 'line', source: 'walk', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': isDark() ? '#7ab8ff' : '#1e6fd9', 'line-width': 5, 'line-dasharray': [0.1, 1.6] } });
  map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': isDark() ? '#12301f' : '#ffffff', 'line-width': 11 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': isDark() ? '#5fd690' : '#2f8f5b', 'line-width': 7 } });
  // GPX の道順から外れたとき、元の道順に戻るまでの道（青い点線）
  map.addLayer({ id: 'back-route', type: 'line', source: 'backRoute', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1e88e5', 'line-width': 6, 'line-dasharray': [1.5, 1] } });
  // ルートの線をつかむための太い透明な線（指でも押しやすいように）
  map.addLayer({ id: 'route-hit', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': 28, 'line-opacity': 0.01 } });
  // ドラッグ中の引き直しの見本（点線）
  // ルート沿いのスタンド（給）・休憩場所（休）
  map.addLayer({ id: 'poi-dot', type: 'circle', source: 'pois', minzoom: 9, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 14, 9], 'circle-color': ['match', ['get', 'k'], 'fuel', '#e65100', '#00897b'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
  // 文字のレイヤーは地図のスタイル（字の形の置き場所 glyphs）が読み込まれてから。起動直後の空のスタイルでは足せない
  if (map.getStyle()?.glyphs) map.addLayer({ id: 'poi-label', type: 'symbol', source: 'pois', minzoom: 12, layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#fff' } });
  map.addLayer({ id: 'drag-line', type: 'line', source: 'dragLine', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': isDark() ? '#5fd690' : '#2f8f5b', 'line-width': 4, 'line-dasharray': [1, 1.5] } });
}

// テーマ: 自動（スマホの設定に合わせる）/ ライト / ダーク
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => settings.theme === 'dark' || (settings.theme === 'auto' && darkMQ.matches);
function applyTheme() {
  document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = isDark() ? '#1d2733' : '#ffffff';
  $('#btn-theme').textContent = { auto: '◐', light: '☀', dark: '☾' }[settings.theme];
  loadBaseStyle().catch(() => toast('地図を読み込めませんでした'));
}
$('#btn-theme') && ($('#btn-theme').onclick = () => {
  settings.theme = { auto: 'light', light: 'dark', dark: 'auto' }[settings.theme];
  save('settings', settings);
  applyTheme();
  toast({ auto: '表示: 自動（スマホの設定に合わせる）', light: '表示: ライト', dark: '表示: ダーク' }[settings.theme]);
});

// 夜用の配色（Googleマップの夜モードに近い紺〜グレー系）。昼用の地図の色を差し替えて作る
const NIGHT = [
  [/^background$/, { 'background-color': '#242f3e' }],
  [/^natural_earth$/, { 'raster-opacity': 0.15 }],
  [/^(park|landcover_(wood|grass|wetland)|landuse_(pitch|track|cemetery))$/, { 'fill-color': '#263c3f', 'fill-outline-color': '#263c3f' }],
  [/^park_outline$/, { 'line-color': '#2c4447' }],
  [/^landuse_residential$/, { 'fill-color': '#27313f' }],
  [/^(landuse_|landcover_|aeroway_fill)/, { 'fill-color': '#2a3444' }],
  [/^water$/, { 'fill-color': '#17263c' }],
  [/^waterway/, { 'line-color': '#17263c' }],
  [/^building$/, { 'fill-color': '#2c3646', 'fill-outline-color': '#323d4f' }],
  [/^aeroway_(runway|taxiway)/, { 'line-color': '#3a4454' }],
  [/rail/, { 'line-color': '#3a4454' }],
  [/casing$/, { 'line-color': '#1b2330' }],
  [/motorway/, { 'line-color': '#8a6d4a' }],
  [/trunk_primary/, { 'line-color': '#6e6352' }],
  [/(secondary_tertiary|_link$)/, { 'line-color': '#55606f' }],
  [/(minor|street|service_track)/, { 'line-color': '#3d4858' }],
  [/path_pedestrian/, { 'line-color': '#344050' }],
  [/^boundary/, { 'line-color': '#4b6878' }],
];
function nightify(style) {
  for (const l of style.layers) {
    const p = (l.paint ??= {});
    if (l.type === 'symbol') {
      p['text-color'] = /water/.test(l.id) ? '#6d8bb5' : /highway/.test(l.id) ? '#9aa6b5' : /transit/.test(l.id) ? '#8fb3d9' : /label_(city|town|state)/.test(l.id) ? '#e3e7ec' : '#c3cad3';
      p['text-halo-color'] = '#1b2430';
      continue;
    }
    const rule = NIGHT.find(([re]) => re.test(l.id));
    if (rule) for (const [k, v] of Object.entries(rule[1])) if (k.split('-')[0] === l.type || l.type === 'background' || l.type === 'raster') p[k] = v;
  }
  return style;
}

const styleCache = {};
const JA_NAME = ['coalesce', ['get', 'name:ja'], ['get', 'name']];
// 道路の正式名 → 通称（例: 「○○△△線」→「○○街道」）
// 地図データの alt_name を Nominatim で調べて端末に覚えておく
const aliasCache = load('roadAliasCache', {}); // 正式名 → 通称（通称なしは ''）
const myRoadNames = load('myRoadNames', {});   // 自分で付けた呼び名（いちばん優先）
const allAliases = () => {
  const out = {};
  for (const [k, v] of Object.entries(aliasCache)) if (v) out[k] = v;
  return Object.assign(out, myRoadNames);
};
function roadNameExpr() {
  const pairs = Object.entries(allAliases()).flat();
  return pairs.length ? ['match', JA_NAME, ...pairs, JA_NAME] : JA_NAME;
}
// 案内文の正式名を通称に。長い名前から置き換える（短い名前が長い名前の一部のことがあるため）
const useCommonNames = (t) => t && Object.entries(allAliases()).sort((a, b) => b[0].length - a[0].length)
  .reduce((acc, [a, b]) => acc.split(a).join(b), t);

// 住所検索のサーバー（OSMF の Nominatim）の利用規約: 1 秒に 1 回まで・入力中の候補出し（オートコンプリート）は禁止・
// アプリが自動で何度も頼むのは控える。なので Nominatim は、Enter で探したとき・長押し・ルートの道路の通称だけに使い、
// どれもここを通して 1.1 秒あける
var nominatimGate = null; // var: 下の rateGate が読み込まれてから作る
async function nominatim(url) {
  nominatimGate ??= rateGate(1100);
  await nominatimGate();
  return fetch(url).then((r) => r.json());
}
const aliasQueue = new Map();
let aliasBusy = false;
// 「〜線」で終わる名前（都道・県道の正式名）だけ調べる
function requestAlias(name, near) {
  if (!name || !/線$/.test(name) || name in aliasCache || name in myRoadNames || aliasQueue.has(name)) return;
  aliasQueue.set(name, near);
  pumpAliases();
}
async function pumpAliases() {
  if (aliasBusy) return;
  aliasBusy = true;
  let changed = false;
  while (aliasQueue.size) {
    const [name, near] = aliasQueue.entries().next().value;
    aliasQueue.delete(name);
    try {
      // 同じ正式名が別の県にもあるので、近くに絞って探す
      const d = 0.3;
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&namedetails=1&limit=5&accept-language=ja&countrycodes=jp`
        + `&viewbox=${near[1] - d},${near[0] + d},${near[1] + d},${near[0] - d}&bounded=1&q=${encodeURIComponent(name)}`;
      const j = await nominatim(url);
      const nd = j.map((r) => r.namedetails || {}).find((n) => (n['name:ja'] || n.name) === name && (n['alt_name:ja'] || n.alt_name || n['loc_name:ja'] || n.loc_name));
      const alt = nd ? (nd['alt_name:ja'] || nd.alt_name || nd['loc_name:ja'] || nd.loc_name).split(';')[0].trim() : '';
      aliasCache[name] = alt;
      if (alt) changed = true;
    } catch { /* 通信エラーは覚えずに次回また調べる */ }
  }
  save('roadAliasCache', aliasCache);
  aliasBusy = false;
  if (changed) applyAliases();
}
// 新しく分かった通称を地図の文字と案内文に反映
function applyAliases() {
  const expr = roadNameExpr();
  for (const st of Object.values(styleCache)) for (const l of st.layers) if (/^highway-name/.test(l.id)) l.layout['text-field'] = expr;
  for (const l of map.getStyle()?.layers || []) if (/^highway-name/.test(l.id)) map.setLayoutProperty(l.id, 'text-field', expr);
  for (const c of candidates) for (const L of c.legs) L.maneuvers.forEach(cleanManeuver);
  if (current) renderSheet(candidates.indexOf(current));
}
// 通称を調べるのは、出したルートが通る道路だけ（selectRoute）。前は地図を動かすたびに画面の道路名を全部調べていたが、
// Nominatim の利用規約（アプリが自動で何度も頼むのは控える）に合わないのでやめた
let baseStyleSeq = 0;
async function loadBaseStyle() {
  const name = isDark() ? 'night' : 'day';
  const my = ++baseStyleSeq;
  if (!styleCache[name]) {
    const style = await fetch('https://tiles.openfreemap.org/styles/liberty').then((r) => r.json());
    // 3D の建物は消す。店・寺社・公園などの名前とアイコン（poi_r…）は、原付のときは隠して、歩くときだけ出す（目印になるので）
    style.layers = style.layers.filter((l) => l.type !== 'fill-extrusion');
    for (const l of style.layers) if (/^poi_r/.test(l.id)) (l.layout ??= {}).visibility = 'none';
    // 道路番号の標識は間隔をあけて数を減らす
    for (const l of style.layers) if (/shield/.test(l.id)) Object.assign(l.layout, { 'symbol-spacing': 700 });
    for (const l of style.layers) {
      // 名前を出す文字だけ日本語にする（道路番号の標識は番号のまま）。道路名は通称に置き換える
      const tf = l.layout?.['text-field'];
      if (tf && JSON.stringify(tf).includes('name')) l.layout['text-field'] = /^highway-name/.test(l.id) ? roadNameExpr() : JA_NAME;
    }
    styleCache[name] = name === 'night' ? nightify(style) : style;
  }
  if (my === baseStyleSeq) map.setStyle(styleCache[name], { diff: false });
}
map.on('style.load', addOverlays);
darkMQ.addEventListener('change', () => settings.theme === 'auto' && applyTheme());
applyTheme();

let popup = null;
function openPopup(lngLat, content, opts = {}) {
  popup?.remove();
  popup = new maplibregl.Popup({ maxWidth: '280px', ...opts }).setLngLat(lngLat);
  if (typeof content === 'string') popup.setHTML(content); else popup.setDOMContent(content);
  popup.addTo(map);
}
const htmlMarker = (html, latlng, opts = {}) => {
  const e = el('div'); e.innerHTML = html;
  return new maplibregl.Marker({ element: e.firstElementChild, ...opts }).setLngLat(ll(latlng)).addTo(map);
};
// パネルに隠れない範囲に収める
function mapPadding() {
  const wide = innerWidth >= 640;
  const sheet = $('#sheet').hidden ? innerHeight : $('#sheet').getBoundingClientRect().top;
  return {
    top: wide ? 30 : $('#search').getBoundingClientRect().bottom + 15,
    bottom: wide ? 30 : innerHeight - sheet + 15,
    left: wide ? $('#search').getBoundingClientRect().right + 30 : 25,
    right: 70,
  };
}
function fitRoute(latlngs) {
  let w = 180, e = -180, s = 90, n = -90;
  for (const [la, lo] of latlngs) { w = Math.min(w, lo); e = Math.max(e, lo); s = Math.min(s, la); n = Math.max(n, la); }
  map.fitBounds([[w, s], [e, n]], { padding: mapPadding(), maxZoom: 17, duration: 600 });
}
const flyTo = (latlng, zoom) => map.easeTo({ center: ll(latlng), zoom: Math.max(map.getZoom(), zoom), duration: 600 });

// ===== 現在地 =====
let me = null; // {lat, lon, speed, heading, acc, rough}
const ROUGH_ACC = 500; // これより誤差が大きい現在地は出発地に使わない
let meMarker = null, firstFix = true;
const onPosition = [];
if ('geolocation' in navigator) {
  navigator.geolocation.watchPosition((p) => {
    me = { lat: p.coords.latitude, lon: p.coords.longitude, speed: p.coords.speed, heading: p.coords.heading, acc: p.coords.accuracy, t: p.timestamp };
    // パソコンなど GPS のない端末は Wi-Fi や IP から推測した位置で、数 km ずれることがある
    me.rough = me.acc > ROUGH_ACC;
    if (!meMarker) meMarker = htmlMarker('<div class="me-marker"><div class="me-arrow"></div></div>', [me.lat, me.lon], { rotationAlignment: 'map' });
    else meMarker.setLngLat([me.lon, me.lat]);
    meMarker.getElement().classList.toggle('rough', me.rough);
    setOverlay('meAcc', fc(me.acc > 30 ? [circlePolygon([me.lat, me.lon], me.acc, {})] : []));
    if (firstFix && !current) map.jumpTo({ center: [me.lon, me.lat], zoom: me.rough ? 12 : 15 });
    $('#from').placeholder = me.rough ? '出発地を入力' : '出発地（空なら現在地）';
    if (firstFix && me.rough) toast(`この端末の現在地はおおよそです（誤差 約${fmtDist(me.acc)}）。出発地は入力してください`, 6000);
    firstFix = false;
    onPosition.forEach((f) => f(me));
  }, (e) => {
    if (!firstFix) return;
    firstFix = false;
    $('#from').placeholder = '出発地を入力';
    toast(e.code === 1 ? '位置情報が許可されていないので、出発地を入力してください' : '現在地を取得できませんでした。出発地を入力してください', 5000);
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}
$('#btn-locate').onclick = () => { if (me) flyTo([me.lat, me.lon], 16); else toast('現在地を取得中…'); };

// ===== 地点（出発・経由・目的地） =====
// place: {lat, lon, name} / from が null の場合は現在地
// park: 原付を停める駐車場（選んだときだけ）。原付はここまで、そこから目的地まで歩く
// through: 経由点（止まらずに通るだけの点。「経由点・ルート指定」の所）
const places = { from: null, vias: [], to: null, park: null, through: [] };
const recent = load('recent', []);
// マイスポット（長押しで名前を付けて保存）
const mySpots = load('myspots', []);
const normName = (t) => t.normalize('NFKC').replace(/\s/g, '').toLowerCase();
function matchSpots(q) {
  const n = normName(q);
  const hit = (sp) => [sp.name, ...(sp.aliases || [])].some((a) => normName(a).includes(n) || (n.length >= 3 && n.includes(normName(a))));
  // 名前が入力にぴったりのものを先に
  const exact = (sp) => [sp.name, ...(sp.aliases || [])].some((a) => normName(a) === n) ? 0 : 1;
  return mySpots.filter(hit).map((sp) => ({ ...sp, detail: 'マイスポット' + (sp.detail ? '・' + sp.detail : ''), spot: true }))
    .sort((a, b) => exact(a) - exact(b));
}

function setPlace(slot, place, input) {
  // 履歴やマイスポットの元データを、ピンのドラッグなどで書き換えないようにコピーして持つ
  place = place && { ...place };
  if (slot === 'from') places.from = place;
  else if (slot === 'to') { places.to = place; setPark(null, false); }
  else places.vias[slot] = place;
  if (input) input.value = place ? place.name : '';
  drawPins();
}
let pinMarkers = [];
function drawPins() {
  pinMarkers.forEach((m) => m.remove());
  pinMarkers = [];
  // ドラッグで位置を細かく直せる（住所検索は「〜番」までなので）
  const pin = (p, color) => {
    if (!p) return;
    const m = htmlMarker(`<div class="pin" style="background:${color}"></div>`, [p.lat, p.lon], { draggable: true });
    m.on('dragend', () => {
      const { lat, lng } = m.getLngLat();
      Object.assign(p, { lat, lon: lng });
      delete p.noVehicle; delete p.publicOnly; // 自分で決めた位置なので、そのまま目指す
      if (places.to && !nav.on) planRoute({ keepView: true });
    });
    pinMarkers.push(m);
  };
  pin(places.from, '#1e88e5');
  places.vias.forEach((v) => pin(v, '#8e8e8e'));
  pin(places.to, '#c62828');
  drawThroughPins();
}

// 経由地・目的地の左の 🛵/🚶: その地点まで原付で行くか歩くか。歩きの区間は最後にまとめる（原付を停めてから歩く）
function modeButton(mode = 'moped') {
  const b = el('button', { className: 'mode', type: 'button' });
  setMode(b, mode);
  b.onclick = () => {
    setMode(b, b.dataset.mode === 'walk' ? 'moped' : 'walk');
    if (places.to) planRoute();
  };
  return b;
}
function setMode(b, mode) {
  b.dataset.mode = mode;
  b.textContent = mode === 'walk' ? '🚶' : '🛵';
  b.title = mode === 'walk' ? 'ここまで歩く（押すと原付に）' : 'ここまで原付（押すと歩きに）';
  b.classList.toggle('walk', mode === 'walk');
}
$('#mode-to').onclick = () => {
  const b = $('#mode-to');
  setMode(b, b.dataset.mode === 'walk' ? 'moped' : 'walk');
  if (places.to) planRoute();
};
setMode($('#mode-to'), 'moped');
// 地点と区間の行き方をまとめる。ride: 原付で行く地点（最後が原付を停める所）、walk: その後に歩いて行く地点
function tripPlan() {
  const rows = [...$('#vias').children];
  // 文字は入っているのに候補から選ばれていない経由地（その経由地が無いことになり、行き方がずれる）
  const loose = rows.find((r, i) => !places.vias[i] && r.querySelector('input').value.trim());
  if (loose) return { error: `経由地「${loose.querySelector('input').value.trim()}」がまだ決まっていません。入力欄を押して候補から選んでください`, input: loose.querySelector('input') };
  const stops = places.vias.map((p, i) => p && { p, mode: rows[i]?.querySelector('.mode')?.dataset.mode || 'moped' }).filter(Boolean);
  if (places.to) stops.push({ p: places.to, mode: $('#mode-to').dataset.mode });
  const k = stops.findIndex((x) => x.mode === 'walk');
  if (k < 0) return { ride: stops.map((x) => x.p), walk: null };
  if (k === 0) return { error: '出発地から歩くルートはまだ作れません。最初の区間は 🛵 にしてください' };
  if (stops.slice(k).some((x) => x.mode !== 'walk')) return { error: '歩いた後にまた原付に乗るルートはまだ作れません。🚶 の区間は最後にまとめてください' };
  return { ride: stops.slice(0, k).map((x) => x.p), walk: stops.slice(k).map((x) => x.p) };
}

function addViaField(place, mode = 'moped') {
  const i = places.vias.length;
  places.vias.push(place ? { ...place } : null);
  const input = el('input', { placeholder: '経由地を検索', autocomplete: 'off' });
  const rm = el('button', { className: 'rm', type: 'button', textContent: '✕', ariaLabel: '経由地を削除' });
  const row = el('div', { className: 'field' }, el('span', { className: 'dot via' }), modeButton(mode), input, rm);
  $('#vias').append(row);
  bindSearch(input, () => [...$('#vias').children].indexOf(row));
  rm.onclick = () => {
    const k = [...$('#vias').children].indexOf(row);
    // 原付で止まる経由地が減ると、その後ろの区間の番号が 1 つずれる（経由点の区間もずらす）
    if (places.vias[k] && row.querySelector('.mode').dataset.mode !== 'walk') {
      const ri = places.vias.slice(0, k).filter((v, j) => v && $('#vias').children[j].querySelector('.mode').dataset.mode !== 'walk').length;
      for (const t of places.through) if (t.leg > ri) t.leg--;
    }
    places.vias.splice(k, 1); row.remove(); drawPins();
  };
  if (place) input.value = place.name;
  else input.focus();
  return i;
}
$('#btn-via').onclick = () => addViaField();
$('#btn-swap').onclick = () => {
  const from = places.from || (me ? { lat: me.lat, lon: me.lon, name: '現在地' } : null);
  setPlace('from', places.to, $('#from'));
  setPlace('to', from, $('#to'));
  // 区間が 1 つなら、経由点も逆の順に（向きも反対に）
  if (legCount() === 1) {
    places.through.reverse();
    for (const t of places.through) if (t.heading != null) t.heading = (t.heading + 180) % 360;
    drawPins();
  }
};

// ===== 検索（候補） =====
const suggest = $('#suggest');
let suggestFor = null;

// 検索候補に出す種類
function placeKind(key, value) {
  const k = `${key}=${value}`;
  const table = [
    [/^natural=(peak|volcano)$/, '山頂'], [/^natural=/, '自然'],
    [/^(railway|public_transport)=(station|halt)$/, '駅'], [/^highway=bus_stop$/, 'バス停'],
    [/^amenity=motorcycle_parking$/, 'バイク駐車場'], [/^amenity=parking$/, '駐車場'], [/^amenity=fuel$/, 'ガソリンスタンド'],
    [/^amenity=toilets$/, 'トイレ'], [/^amenity=(restaurant|cafe|fast_food)$/, '飲食店'],
    [/^tourism=viewpoint$/, '展望'], [/^tourism=/, '観光'], [/^leisure=park$/, '公園'], [/^shop=/, '店'],
    [/^amenity=(place_of_worship)$/, '寺社'], [/^historic=/, '史跡'],
    [/^highway=(motorway_junction)$/, 'IC'], [/^highway=/, '道路'], [/^place=/, '地名'], [/^boundary=/, '地名'],
  ];
  return (table.find(([re]) => re.test(k)) || [])[1] || '';
}

// 検索のサーバーが返事をしないとき、いつまでも待たない（止まった・混んでいるサービスがあっても、ほかの結果で出す）
const giveUpAfter = (ms) => (AbortSignal.timeout ? { signal: AbortSignal.timeout(ms) } : {});
// ひらがな・カタカナだけの入力を漢字に変換した候補（Google の変換を使う。使えなければ空）
async function kanaToKanji(q) {
  if (!/^[\u3041-\u309f\u30a0-\u30ffー\s]+$/.test(q)) return [];
  try {
    const j = await fetch(`https://www.google.com/transliterate?langpair=ja-Hira%7Cja&text=${encodeURIComponent(q)}`, giveUpAfter(5000)).then((r) => r.json());
    const isKana = (t) => /^[\u3041-\u309f\u30a0-\u30ffー\uff66-\uff9f\s]+$/.test(t);
    // 区切られて返ってきたら、各区切りの第 1 候補をつなげる。1 つならその候補を上から
    const words = j.length === 1 ? j[0][1].filter((t) => !isKana(t)).slice(0, 2) : [j.map((seg) => seg[1][0]).join('')];
    return words.filter((w) => w && w !== q);
  } catch { return []; }
}

async function searchPlaces(q, opts = {}) {
  if (!opts.noFallback) {
    // ひらがなで入れたときは、漢字に変換した言葉でも探して先に出す
    const [conv, direct] = await Promise.all([
      kanaToKanji(q.trim()).then((ws) => Promise.all(ws.map((w) => searchPlaces(w, { noFallback: true })
        .then((l) => l.map((x) => ({ ...x, detail: `${x.detail}（「${w}」で検索）` })))))).then((ls) => ls.flat()),
      searchPlaces(q, { ...opts, noFallback: true, inner: true }),
    ]);
    if (conv.length) return dedupePlaces([...conv, ...direct]).slice(0, 10);
    if (direct.length) return direct;
    return searchFallback(q, opts);
  }
  const c = map.getCenter();
  const bias = me || { lat: c.lat, lon: c.lng };
  const photonQuery = (query, extra = '', suffix = '') => fetch(`${PHOTON}?q=${encodeURIComponent(query)}&limit=7&lang=default&lat=${bias.lat}&lon=${bias.lon}&bbox=122,20,154,46${extra}`, giveUpAfter(8000))
    .then((r) => r.json())
    .then((j) => j.features.map((f) => {
      const p = f.properties;
      const area = [...new Set([p.state, p.city, p.district || p.locality, p.street].filter(Boolean))].join(' ');
      // 歩道・歩行者用の道は原付で入れないので一言そえる
      const foot = p.osm_key === 'highway' && /^(pedestrian|footway|path|steps|cycleway)$/.test(p.osm_value);
      const kind = placeKind(p.osm_key, p.osm_value);
      return {
        name: (p.name || p.street || area) + suffix,
        detail: (kind ? `［${kind}］` : '') + area + (foot ? '・歩行者用（原付は手前まで）' : ''),
        noVehicle: foot, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
      };
    })).catch(() => []);
  // 地図データの駅名は「駅」なしで登録されているので、「〜駅」は駅に絞って探し直す
  const station = /.駅$/.test(q) ? photonQuery(q.slice(0, -1), '&osm_tag=railway:station', '駅').then((l) => l.slice(0, 3)) : Promise.resolve([]);
  const photon = Promise.all([station, photonQuery(q)]).then(([st, all]) => [...st, ...all]);
  // 国土地理院の住所検索は公開の API として案内されているものではないので、止まっても困らないように（返事がなければ Photon などの結果だけで出す）
  const gsi = fetch(`${GSI_SEARCH}?q=${encodeURIComponent(q)}`, giveUpAfter(6000))
    .then((r) => r.json())
    .then((j) => j.slice(0, 4).map((f, i) => {
      const title = f.properties.title;
      // 地理院の住所検索は「〜番」「〜番地」までしか返さない（号・枝番は捨てられる）。
      // 入力のほうが数字が多い（細かい）ときは、入力した住所のまま表示する
      const nums = (t) => (t.normalize('NFKC').match(/\d+|[一二三四五六七八九十]+丁目/g) || []).length;
      const finer = i === 0 && nums(q) > nums(title);
      return { name: finer ? q.trim() : title, detail: finer ? `住所・${title}の位置（ピンをドラッグで調整できます）` : '住所', lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
    }))
    .catch(() => []);
  const [a, b] = await Promise.all([photon, gsi]);
  const spots = opts.inner || !opts.noFallback ? matchSpots(q) : [];
  // マイスポットと同じ場所を指す検索結果は消す（名前ずれの元データ）
  const notNearSpot = (p) => !spots.some((sp) => haversine([sp.lat, sp.lon], [p.lat, p.lon]) < 80);
  // 住所っぽい入力なら地理院を優先
  const addressLike = /[都道府県市区町村丁目番]/.test(q) && /\d|[一二三四五六七八九十]丁目/.test(q);
  return dedupePlaces([...spots, ...(addressLike ? [...b, ...a] : [...a, ...b]).filter(notNearSpot)]);
}
async function searchFallback(q, opts = {}) {
  // 見つからないとき: 別の検索サービス → 「旧」「新」などを外して再検索（地図上は「旧」なしの名前で登録されていることが多い）
  // 入力中（typing）は Nominatim を使わない（利用規約で入力中の候補出しは禁止）。Enter で探したときだけ
  const nomi = opts.typing ? [] : await nominatimSearch(q);
  if (nomi.length) return nomi;
  const loose = q.replace(/^(旧|新|元|奥|東|西|南|北)/, '').replace(/(跡|跡地)$/, '').trim();
  if (loose !== q && loose.length >= 2) {
    const r = await searchPlaces(loose, { noFallback: true });
    return r.map((p) => ({ ...p, detail: `${p.detail}（「${loose}」で検索）` }));
  }
  return [];
}
// 同じ名前でほぼ同じ場所（200m以内）の候補は1つにまとめる
function dedupePlaces(list) {
  const out = [];
  for (const p of list) if (!out.some((o) => o.name === p.name && haversine([o.lat, o.lon], [p.lat, p.lon]) < 200)) out.push(p);
  return out;
}
async function nominatimSearch(q) {
  try {
    const j = await nominatim(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=jp&accept-language=ja&limit=5&q=${encodeURIComponent(q)}`);
    return j.map((r) => ({ name: r.name || r.display_name.split(',')[0], detail: r.display_name.split(',').slice(1, 4).reverse().join(' '), lat: +r.lat, lon: +r.lon, kind: `${r.category}=${r.type}` }));
  } catch { return []; }
}

// 候補の欄に「検索中…」「見つかりませんでした」を出す（ひらがなは変換するぶん時間がかかるので、待っているのが分かるように）
function showSuggestStatus(text) {
  suggest.replaceChildren(el('li', { className: 'status', textContent: text }));
  suggest.hidden = false;
}
function showSuggestions(list, onPick) {
  suggest.replaceChildren(...list.map((p) => {
    const li = el('li', {}, p.name, el('small', { textContent: p.detail || '' }));
    li.onpointerdown = (e) => { e.preventDefault(); onPick(p); };
    return li;
  }));
  suggest.hidden = list.length === 0;
}

function bindSearch(input, slotFn) {
  let timer, seq = 0;
  const pick = (p) => {
    if (slotFn() === 'to') dropImported();
    setPlace(slotFn(), p, input);
    suggest.hidden = true; input.blur();
    rememberRecent(p);
    if (places.to) planRoute();
    else flyTo([p.lat, p.lon], 15);
  };
  const run = async () => {
    const q = input.value.trim();
    const my = ++seq;
    if (q.length < 2) {
      const base = slotFn() === 'from' && me ? [{ name: '現在地', detail: 'GPS', current: true }] : [];
      showSuggestions([...base, ...mySpots.map((sp) => ({ ...sp, detail: 'マイスポット' })), ...recent], (p) => p.current ? (setPlace('from', null, input), suggest.hidden = true, input.blur(), places.to && planRoute()) : pick(p));
      return;
    }
    if (suggestFor === input) showSuggestStatus('検索中…');
    const list = await searchPlaces(q, { typing: true });
    if (my !== seq || suggestFor !== input) return;
    if (list.length) showSuggestions(list, pick);
    else showSuggestStatus('見つかりませんでした（Enter・検索キーで、別の検索サービスでも探します）');
  };
  input.addEventListener('focus', () => { suggestFor = input; run(); });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 350); });
  input.addEventListener('blur', () => setTimeout(() => { if (suggestFor === input) suggest.hidden = true; }, 150));
  input.addEventListener('keydown', async (e) => {
    // 変換中（ひらがなを確定する Enter）は検索しない
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    suggestFor = input;
    const my = ++seq;
    showSuggestStatus('検索中…');
    const list = await searchPlaces(input.value.trim());
    if (my !== seq) return;
    // 候補が1つなら決定、複数なら一覧から選んでもらう（同名の別の場所に勝手に決めない）
    if (list.length === 1) pick(list[0]);
    else if (list.length) showSuggestions(list, pick);
    else showSuggestStatus('見つかりませんでした');
  });
}
bindSearch($('#from'), () => 'from');
bindSearch($('#to'), () => 'to');

function rememberRecent(p) {
  const i = recent.findIndex((r) => r.name === p.name && Math.abs(r.lat - p.lat) < 1e-4);
  if (i >= 0) recent.splice(i, 1);
  recent.unshift({ name: p.name, detail: '履歴', lat: p.lat, lon: p.lon, noVehicle: p.noVehicle });
  recent.length = Math.min(recent.length, 8);
  save('recent', recent);
}

// 長押し（指でもマウスでも）/ 右クリックで地点指定
// fromMouse: マウスの長押しのときは、ボタンを離したときのクリックでメニューが閉じないようにする
async function placeMenu(lngLat, fromMouse = false) {
  const { lat, lng } = lngLat;
  const place = { lat, lon: lng, name: `${lat.toFixed(5)}, ${lng.toFixed(5)}` };
  const btn = (label, fn) => { const b = el('button', { textContent: label }); b.onclick = () => { popup?.remove(); fn(); }; return b; };
  const box = el('div', { className: 'menu' },
    el('div', { className: 'pname', textContent: place.name }),
    btn('ここへ行く', () => { dropImported(); setPlace('to', place, $('#to')); planRoute(); }),
    btn('ここから出発', () => { setPlace('from', place, $('#from')); if (places.to) planRoute(); }),
    btn('経由地にする', () => { addViaField(place); drawPins(); if (places.to) planRoute(); }),
    // 止まらずに通るだけの点（この道を通りたい、のとき）
    btn('ここを通る（経由点）', () => addThrough(place)),
    btn('★ 名前を付けて保存', () => {
      const name = prompt('この場所の名前（検索で一番上に出ます）', place.name);
      if (!name) return;
      mySpots.unshift({ name: name.trim(), lat: place.lat, lon: place.lon });
      save('myspots', mySpots);
      toast(`「${name.trim()}」をマイスポットに保存しました`);
    }));
  // 近くの道路名（正式名）があれば呼び名を変えられるようにする
  const pt = map.project(lngLat);
  const road = map.queryRenderedFeatures([[pt.x - 40, pt.y - 40], [pt.x + 40, pt.y + 40]])
    .filter((f) => /^highway-name/.test(f.layer.id)).map((f) => f.properties['name:ja'] || f.properties.name).find(Boolean);
  if (road) box.append(btn(`✎ 「${allAliases()[road] || road}」の呼び名を変える`, () => {
    const v = prompt(`「${road}」をなんと表示する？（空にすると元に戻す）`, allAliases()[road] || '');
    if (v === null) return;
    if (v.trim()) myRoadNames[road] = v.trim(); else delete myRoadNames[road];
    save('myRoadNames', myRoadNames);
    applyAliases();
    toast(v.trim() ? `「${road}」を「${v.trim()}」と表示します` : `「${road}」の呼び名を元に戻しました`);
  }));
  box.insertAdjacentHTML('beforeend', svLink(lat, lng));
  openPopup(lngLat, box, fromMouse ? { closeOnClick: false } : {});
  if (fromMouse) {
    const p = popup;
    // ボタンを離した後の次のクリック（地図のほかの所）で閉じる
    addEventListener('mouseup', () => setTimeout(() => map.once('click', () => { if (popup === p) p.remove(); })), { once: true });
  }
  try {
    const j = await nominatim(`${NOMINATIM_REVERSE}?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&accept-language=ja`);
    if (j.display_name) {
      const a = j.address || {};
      place.name = j.name || [a.city || a.town || a.village, a.suburb || a.quarter || a.neighbourhood, a.road].filter(Boolean).join(' ') || j.display_name;
      box.querySelector('.pname').textContent = place.name;
    }
  } catch {}
}
map.on('contextmenu', (e) => placeMenu(e.lngLat));
// スマホ: 1本指で 0.5 秒押したまま動かさない
let pressTimer = null, pressStart = null;
map.on('touchstart', (e) => {
  clearTimeout(pressTimer);
  if (e.originalEvent.touches.length !== 1) return;
  pressStart = e.point;
  pressTimer = setTimeout(() => placeMenu(e.lngLat), 550);
});
map.on('touchmove', (e) => { if (pressStart && (Math.abs(e.point.x - pressStart.x) > 10 || Math.abs(e.point.y - pressStart.y) > 10)) clearTimeout(pressTimer); });
for (const ev of ['touchend', 'touchcancel', 'zoomstart']) map.on(ev, () => clearTimeout(pressTimer));
// パソコン: 左ボタンを 0.5 秒押したまま動かさない
let mouseTimer = null, mouseStart = null;
map.on('mousedown', (e) => {
  clearTimeout(mouseTimer);
  if (e.originalEvent.button !== 0) return;
  mouseStart = [e.originalEvent.clientX, e.originalEvent.clientY];
  mouseTimer = setTimeout(() => placeMenu(e.lngLat, true), 550);
});
// 地図を引っぱっている間は地図の mousemove が来ないので、ページの mousemove で見る
addEventListener('mousemove', (e) => { if (mouseStart && (Math.abs(e.clientX - mouseStart[0]) > 5 || Math.abs(e.clientY - mouseStart[1]) > 5)) { clearTimeout(mouseTimer); mouseStart = null; } });
addEventListener('mouseup', () => { clearTimeout(mouseTimer); mouseStart = null; });
for (const ev of ['zoomstart', 'wheel']) map.on(ev, () => clearTimeout(mouseTimer));

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  popup?.remove();
  suggest.hidden = true;
});

// 現在地の誤差の円など（中心 [lat, lon]・半径 m）
function circlePolygon(c, radius, props) {
  const ring = [];
  for (let k = 0; k <= 32; k++) {
    const a = (k / 32) * 2 * Math.PI;
    ring.push([c[1] + (radius * Math.sin(a)) / (R * Math.cos(c[0] * Math.PI / 180)) * 180 / Math.PI, c[0] + (radius * Math.cos(a)) / R * 180 / Math.PI]);
  }
  return { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } };
}

// ===== ストリートビュー（Googleマップで開く。APIキー不要） =====
function streetViewUrl(lat, lon, heading) {
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lon.toFixed(6)}`
    + (heading != null ? `&heading=${Math.round((heading + 360) % 360)}` : '');
}
const svLink = (lat, lon, heading, label = '📷 ストリートビュー') =>
  `<a class="sv" href="${streetViewUrl(lat, lon, heading)}" target="_blank" rel="noopener">${label}</a>`;
function bearing(a, b) {
  const f1 = a[0] * Math.PI / 180, f2 = b[0] * Math.PI / 180, dl = (b[1] - a[1]) * Math.PI / 180;
  return Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) * 180 / Math.PI;
}
// 曲がり角の手前から交差点を見る位置と向き
function approachView(shape, idx) {
  let j = idx;
  while (j > 0 && haversine(shape[j], shape[idx]) < 25) j--;
  const from = shape[j], at = shape[idx];
  return { lat: from[0], lon: from[1], heading: j < idx ? bearing(from, at) : null };
}

// ===== 幾何 =====
const R = 6371000;
// prec: 1e6 = Valhalla の polyline6、1e5 = 共有 URL に入れる GPX の線（短くするため）
function decode6(str, prec = 1e6) {
  const out = []; let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += d; else lon += d;
    }
    out.push([lat / prec, lon / prec]);
  }
  return out;
}
// decode6 の逆（[lat, lon] の列 → Valhalla の polyline6）
function encode6(pts, prec = 1e6) {
  let out = '', pLat = 0, pLon = 0;
  const enc = (v) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const [la, lo] of pts) {
    const a = Math.round(la * prec), o = Math.round(lo * prec);
    enc(a - pLat); enc(o - pLon);
    pLat = a; pLon = o;
  }
  return out;
}
// 線が来た向きへ引き返している点（向きが 150° 以上変わる所）の番号
function uturnIdx(shape) {
  // 同じ点が続く所（経由点）は 1 つとして見る
  const k = [];
  for (let i = 0; i < shape.length; i++) if (!i || haversine(shape[i], shape[k.at(-1)]) >= 0.5) k.push(i);
  const out = [];
  for (let j = 1; j < k.length - 1; j++) {
    const [a, b, c] = [shape[k[j - 1]], shape[k[j]], shape[k[j + 1]]];
    const d = Math.abs(((bearing(b, c) - bearing(a, b)) % 360 + 540) % 360 - 180);
    if (d > 150) out.push(k[j]);
  }
  return out;
}
function haversine(a, b) {
  const dLat = (b[0] - a[0]) * Math.PI / 180, dLon = (b[1] - a[1]) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
// 点 p から線分 ab への距離(m)と線分上の位置 t
function segDist(p, a, b) {
  const kx = Math.cos(p[0] * Math.PI / 180) * R * Math.PI / 180, ky = R * Math.PI / 180;
  const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return { d: Math.hypot(ax + t * dx, ay + t * dy), t };
}
function nearestOnLine(p, line, from = 0, to = line.length - 1) {
  let best = { d: Infinity, i: 0, t: 0 };
  for (let i = Math.max(0, from); i < Math.min(to, line.length - 1); i++) {
    const r = segDist(p, line[i], line[i + 1]);
    if (r.d < best.d) best = { d: r.d, i, t: r.t };
  }
  return best;
}
// 線分を太らせた四角形（Valhalla の exclude_polygons 用, [lon,lat] リング）
function bufferPolygon(pts, w = 18) {
  const [a, b] = pts.length > 1 ? [pts[0], pts[pts.length - 1]] : [pts[0], pts[0]];
  const kx = Math.cos(a[0] * Math.PI / 180) * R * Math.PI / 180, ky = R * Math.PI / 180;
  let dx = (b[1] - a[1]) * kx, dy = (b[0] - a[0]) * ky; const len = Math.hypot(dx, dy) || 1;
  if (len < 1) { dx = 1; dy = 0; }
  const ux = dx / (len < 1 ? 1 : len), uy = dy / (len < 1 ? 1 : len);
  const nx = -uy * w, ny = ux * w, ex = ux * w, ey = uy * w;
  const P = (pt, ox, oy) => [pt[1] + ox / kx, pt[0] + oy / ky];
  return [P(a, -ex + nx, -ey + ny), P(b, ex + nx, ey + ny), P(b, ex - nx, ey - ny), P(a, -ex - nx, -ey - ny), P(a, -ex + nx, -ey + ny)];
}

// ===== ルート検索 =====
let current = null;       // 表示中のルート {trip, shape, legs, analysis}
let candidates = [];      // 代替ルート
let planSeq = 0;

function startPlace() {
  if (places.from) return places.from;
  if (me && !me.rough) return { lat: me.lat, lon: me.lon, name: '現在地' };
  return null;
}

// 公開サーバーの決まり「1 秒に 1 回まで」を守るための順番待ち。前に頼んだ時刻から ms あくまで待つ
function rateGate(ms) {
  let next = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + ms;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  };
}
// ルート検索のサーバー（FOSSGIS の Valhalla）の利用規約: 1 秒に 1 回まで・同時につなぐのは 2 本まで。失敗したら少し待って再試行
const valhallaGate = rateGate(1050);
let vActive = 0;
const vQueue = [];
async function valhalla(path, body) {
  if (vActive >= 2) await new Promise((res) => vQueue.push(res));
  vActive++;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await valhallaGate();
        const r = await fetch(VALHALLA + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const j = await r.json();
        if (r.ok) return j;
        if (r.status !== 429 && r.status < 500) throw Object.assign(new Error(j.error || r.statusText), { fatal: true });
        throw new Error(j.error || r.statusText);
      } catch (e) {
        if (e.fatal || attempt >= 2) throw e;
        await new Promise((res) => setTimeout(res, 700 * (attempt + 1)));
      }
    }
  } finally {
    vActive--;
    vQueue.shift()?.();
  }
}

function routeRequest(locs, exclude, variant = {}) {
  const speed = +settings.speed;
  return {
    // 原付で入れない目的地（歩行者用トンネルなど）は、トンネルの中ではなく一番近い外の道まで
    // 経由点は through（止まらない・区間を分けない）
    locations: locs.map((p, i) => ({
      lat: p.lat, lon: p.lon, type: p.through ? 'through' : 'break',
      // 走っている向き（再検索のとき）。この向きに進める道から始めて、いきなり U ターンさせない
      // 経由点の向き（GPX から読んだとき）。往復で同じ道を通るとき、行きと帰りを取り違えないように
      ...((i === 0 || p.through) && p.heading != null ? { heading: Math.round(p.heading), heading_tolerance: p.through ? 60 : 45 } : {}),
      // publicOnly: 一般道（住宅街の道以上）にだけ着地させる。林道・私道・つながっていない砂利道などを避ける
      ...((i > 0 && p.noVehicle) || p.publicOnly ? { search_filter: { exclude_tunnel: i > 0 && !!p.noVehicle, ...(p.publicOnly ? { min_road_class: 'residential' } : {}) } } : {}),
    })),
    costing: 'motor_scooter',
    costing_options: { motor_scooter: { top_speed: speed, use_primary: variant.use_primary ?? +settings.primary, ...(variant.maneuver_penalty ? { maneuver_penalty: variant.maneuver_penalty } : {}), ...(variant.shortest ? { shortest: true } : {}), use_hills: +settings.hills, use_ferry: 0.3 } },
    exclude_polygons: exclude,
    directions_options: { language: 'ja-JP', units: 'kilometers' },
    // ほかの候補は、ふつうの案のときだけ頼む（大通りを避けた案などでも頼むと、ほぼ同じルートが増えて問い合わせが増えるだけ）
    alternates: locs.length === 2 && !Object.keys(variant).length ? 2 : 0,
  };
}

// 公開サーバーは 1 回に 10 地点まで。経由点が多いときは、経由点の所で分けて順に頼み、1 本のルートにつなげる
const MAX_LOCS = 10;
async function routeTrips(locs, exclude, variant) {
  if (locs.length <= MAX_LOCS) {
    const res = await valhalla('/route', routeRequest(locs, exclude, variant));
    return [res.trip, ...(res.alternates || []).map((a) => a.trip)];
  }
  const trips = [];
  let heading = null;
  for (let s = 0; s < locs.length - 1; s += MAX_LOCS - 1) {
    const part = locs.slice(s, s + MAX_LOCS).map((p) => ({ ...p }));
    // つなぎ目は前の部分の終わりの向きのまま走り出す（いきなり U ターンさせない）
    if (s > 0) { part[0] = { ...part[0], through: false, heading: part[0].heading ?? heading }; }
    if (part.at(-1).through) part[part.length - 1] = { ...part.at(-1), through: false };
    const res = await valhalla('/route', routeRequest(part, exclude, variant));
    trips.push({ trip: res.trip, joinThrough: !!locs[s + part.length - 1].through });
    const sh = decode6(res.trip.legs.at(-1).shape);
    let j = sh.length - 2;
    while (j > 0 && haversine(sh[j], sh.at(-1)) < 15) j--;
    heading = sh.length > 1 ? (bearing(sh[j], sh.at(-1)) + 360) % 360 : null;
  }
  // つなぎ目が経由点なら、前の部分の最後の区間と次の部分の最初の区間を 1 つの区間にする（到着・出発の案内は消す）
  const legs = [];
  let joinNext = false;
  for (const { trip, joinThrough } of trips) {
    trip.legs.forEach((leg, i) => {
      if (i === 0 && joinNext) legs[legs.length - 1] = joinLegs(legs.at(-1), leg);
      else legs.push(leg);
    });
    joinNext = joinThrough;
  }
  const sum = (k) => legs.reduce((n, l) => n + (l.summary?.[k] || 0), 0);
  return [{ legs, summary: { length: sum('length'), time: sum('time') } }];
}
function joinLegs(a, b) {
  const sa = decode6(a.shape), sb = decode6(b.shape);
  const ma = a.maneuvers.filter((m) => ![4, 5, 6].includes(m.type));
  const mb = b.maneuvers.filter((m) => ![1, 2, 3].includes(m.type))
    .map((m) => ({ ...m, begin_shape_index: m.begin_shape_index + sa.length, end_shape_index: m.end_shape_index + sa.length }));
  return {
    shape: encode6([...sa, ...sb]), maneuvers: [...ma, ...mb],
    summary: { length: (a.summary?.length || 0) + (b.summary?.length || 0), time: (a.summary?.time || 0) + (b.summary?.time || 0) },
  };
}

// 設定「大通り: なるべく避ける」のとき。Valhalla の use_primary は国道クラスにしか効かないので、
// 県道クラスも含めて大通りを走る距離を数えて、多いルートを不利にする（秒/km）
const avoidBig = () => +settings.primary <= 0.2;
const bigRoadPenalty = (r) => avoidBig() && r.bigKm ? 150 * r.bigKm.main + 90 * r.bigKm.sub : 0;

async function planRoute(opts = {}) {
  // GPX（トラック）を読み込んだときは、候補を出さずに GPX の線そのものを 1 本のルートにする
  if (gpxTrack?.fixed && !opts.start) return planGpx(opts);
  const start0 = opts.start || startPlace();
  const start = start0 && opts.startPublicOnly ? { ...start0, publicOnly: true } : start0;
  if (!start) return toast(me?.rough ? `現在地の誤差が大きい（約${fmtDist(me.acc)}）ので、出発地を入力してください` : '出発地が決まっていません（現在地を取得中）', 5000);
  if (!places.to) return toast('目的地を入れてください');
  // 🚶 の区間があれば、原付はその手前の地点まで（そこで停めて歩く）。なければ駐車場を選んでいればそこまで
  const plan = tripPlan();
  if (plan.error) { plan.input?.focus(); return toast(plan.error, 6000); }
  walkPlan = plan.walk;
  const rideVias = plan.ride.slice(0, -1);
  const goal = plan.walk ? plan.ride.at(-1) : places.park || places.to;
  // 経由点（止まらずに通る点）を区間ごとに差し込む。ナビの再検索では、まだ通っていない経由地・経由点だけ（reroute が渡す）
  normThrough();
  const usedVias = opts.start ? opts.remainingVias || [] : rideVias;
  const usedThrough = opts.start ? opts.through || [] : places.through;
  const locs = withThrough([start, ...usedVias, goal], usedThrough, opts.noHeading);
  const my = ++planSeq;
  if (!opts.quiet) toast('ルート検索中…（ルートのサーバーの決まりで 1 秒に 1 回ずつ頼むので、少し時間がかかります）', 20000);
  // 二段階右折を避けたいときは「大通りを避けた案」も出して、全部の中から良いものを選ぶ
  const avoidTwo = settings.vehicle === '1' && settings.avoidTwoStage;
  // onFirst: ふつうの案（vs[0]）の最初のルートが返ってきたら、ほかの案を待たずに呼ぶ（先に地図に出すため）
  const request = async (vs, extraPolys = [], onFirst = null) => {
    let routes = [], firstErr;
    const lists = await Promise.all(vs.map((v, vi) => routeTrips(locs, extraPolys, v)
      .then((l) => { if (vi === 0 && l.length) onFirst?.(l[0]); return l; })
      .catch((e) => { firstErr ??= e; return []; })));
    routes = lists.flat().map(prepareTrip);
    // ほぼ同じルート（距離 50m・時間 30 秒以内の差）は 1 つにしてから調べる（道路の解析の問い合わせを減らす。最後の候補選びでも同じ基準でまとめている）
    routes = routes.filter((r, i) => !routes.slice(0, i).some((o) => Math.abs(o.trip.summary.length - r.trip.summary.length) < 0.05 && Math.abs(o.trip.summary.time - r.trip.summary.time) < 30));
    for (const r of routes) r.plan = { vias: usedVias, through: usedThrough }; // 再検索で「まだ通っていないもの」を出すため
    await Promise.all(routes.map((r) => analyze(r)));
    if (!routes.length && firstErr) throw firstErr;
    return routes;
  };
  const pick = (routes) => {
    const out = [];
    for (const r of routes.sort((a, b) => score(a) - score(b))) {
      // ほぼ同じルートは1つにまとめる
      const t = r.trip.summary;
      if (!out.some((o) => Math.abs(o.trip.summary.length - t.length) < 0.05 && Math.abs(o.trip.summary.time - t.time) < 30)) out.push(r);
    }
    return out.slice(0, 3);
  };
  // まだ二段階右折が残っていたら、その右折先の道の入口を一時的にふさいだ案も試す（2回まで）
  const refine = async (routes) => {
    routes = routes.concat(await request([{ use_primary: 0.05 }]).catch(() => []));
    if (my !== planSeq) return null;
    const blocks = [];
    let prev = null;
    for (let k = 0; k < 2; k++) {
      const best = pick(routes)[0];
      if (best === prev || !best.twoStage.length) break;
      prev = best;
      blocks.push(...best.twoStage.map((t) => t.exitPoly).filter(Boolean));
      routes = routes.concat(await request([{ use_primary: 0.05 }], blocks).catch(() => []));
      if (my !== planSeq) return null;
    }
    return routes;
  };
  // 低いほど良い: 所要時間(秒) + 大通り（設定） + 二段階右折1回あたり2分 + 曲がる回数（設定）
  // 解析に失敗したルート（二段階右折の数が不明）は少し不利にする
  const score = (r) => r.trip.summary.time
    + bigRoadPenalty(r)
    + (avoidTwo ? (r.analyzed ? 120 * r.twoStage.length : 300) : 0)
    + +settings.turns * r.turns;
  try {
    // 曲がる回数を減らしたいときは「大通りを通しで使う案」も出して比べる
    // 大通りを避けたいときは「大通りを強く避けた案」と「距離が一番短い案」（細い道を通りやすい）も出して比べる
    // 点の少ない GPX・URL から読み込んだルートは、点を結ぶ 1 本だけ（ほかの案は出さない）
    // ナビ中の再検索（opts.start）は、早く出すことを優先して、ふつうの案だけ
    const variants = [{}];
    const more = !singleRoute && !opts.start;
    if (more && +settings.turns) variants.push({ use_primary: 0.9, maneuver_penalty: 120 });
    if (more && avoidBig()) variants.push({ use_primary: 0.02 }, { shortest: true });
    // ルートのサーバーは 1 秒に 1 回までなので、全部の案と解析がそろうまで数秒かかる。
    // ふつうの案の 1 本目が返ってきたら先に地図に出して、そろったら一番良い案に差し替える
    // （ナビの再検索・QR で受け取ったときは先に出さない）
    let early = false;
    const showFirst = (trip) => {
      if (my !== planSeq || opts.start || opts.quiet || opts.prefer || nav.on || variants.length < 2) return;
      const r = prepareTrip(trip);
      r.plan = { vias: usedVias, through: usedThrough };
      r.provisional = true;
      early = true;
      candidates = [r];
      selectRoute(0, !opts.keepView);
      toast('ほかの案と、二段階右折・大通りを調べています…', 20000);
    };
    const routes = await request(variants, [], showFirst);
    if (!routes.length) throw new Error('no route');
    if (my !== planSeq) return;
    // 先に出したルートでナビを始めていたら、差し替えない
    if (early && nav.on) return current;
    candidates = pick(routes);
    if (singleRoute) candidates = candidates.slice(0, 1);
    // 目的地の手前が長い管理用道路・林道（山頂など）なら、一般道の終わりまでにして残りは徒歩
    if (!walkPlan && !places.park && !places.to.publicOnly && (candidates[0].serviceTail || 0) > 0.7 && !opts.start) {
      places.to.publicOnly = true;
      places.to.walkReason = 'service';
      return planRoute({ ...opts, quiet: true });
    }
    $('#toast').hidden = true;
    // QR で受け取ったときは、パソコンで選んでいたのと同じルート（距離と曲がる回数が近いもの）を選ぶ
    const pref = opts.prefer;
    const first = pref ? candidates.reduce((bi, c, j) => {
      const d = (x) => Math.abs(x.trip.summary.length - pref.len) + 0.3 * Math.abs(x.turns - pref.turns);
      return d(c) < d(candidates[bi]) ? j : bi;
    }, 0) : 0;
    selectRoute(first, !opts.keepView && !early); // 先に出していたら、地図の見えている範囲は動かさない
    // まず結果を出してから、二段階右折の少ないルートを裏で探す（ナビ中の再検索ではやらない）
    if (avoidTwo && !opts.quiet && !pref && !singleRoute && candidates[0].twoStage.length) {
      toast('二段階右折の少ないルートを探しています…', 20000);
      refine(routes).then((all) => {
        if (!all || my !== planSeq || nav.on) return;
        const better = pick(all);
        if (better[0] !== candidates[0]) {
          const before = candidates[0].twoStage.length;
          candidates = better;
          selectRoute(0, false);
          toast(`二段階右折 ${before}→${better[0].twoStage.length}か所 のルートに更新しました`, 4000);
        } else toast('これより二段階右折の少ないルートは見つかりませんでした', 3000);
      });
    }
    return candidates[0];
  } catch (e) {
    planRoute.lastError = e; // ナビの再検索で、電波のせいか道が見つからないのかを見分けるため
    if (my !== planSeq) return;
    // 出発地・目的地のすぐそばの道が、原付で走れる道とつながっていない（山道・砂利道・私道など）。
    // 一般道の最寄りに置き直して 1 回だけ探し直し、残りは徒歩にする
    // まず目的地・経由地だけ、それでもだめなら出発地も
    // 経由点の向きの指定が合わない（向きに合う道がない）ことがあるので、向きなしでもう一度
    if (e.fatal && !opts.noHeading && locs.some((p) => p.through && p.heading != null)) return planRoute({ ...opts, noHeading: true });
    const retry = opts.isolatedRetry || 0;
    if (/No path could be found/i.test(e.message) && retry < 2) {
      if (retry === 0) for (const p of [places.to, ...places.vias.filter(Boolean)]) { if (!p.publicOnly) { p.publicOnly = true; p.walkReason = 'isolated'; } }
      else if (places.from && !places.from.publicOnly) places.from.publicOnly = true;
      return planRoute({ ...opts, isolatedRetry: retry + 1, startPublicOnly: retry === 1 });
    }
    toast(/No path could be found/i.test(e.message)
      ? (usedThrough.length ? '原付で行けるルートが見つかりませんでした。経由点が原付で通れない道（高速道路・歩道など）の上にあるかもしれません。経由点を動かすか消してください'
        : '原付で行けるルートが見つかりませんでした（近くの道が一般道とつながっていない可能性があります）')
      : 'ルートが見つかりません: ' + e.message, 6000);
  }
}
$('#btn-route').onclick = () => planRoute();

// 「○○四丁目/Marumaru 4」「○○門, Marumarumon」「○○橋（Marumaru Bridge）」のようなローマ字表記を取り除く
const stripRomaji = (t) => t && t
  .replace(/\/[A-Za-zÀ-ɏ][A-Za-z0-9À-ɏ .'’\-]*/g, '')
  .replace(/([^\x00-\x7F])\s*[,，]\s*[A-Za-zÀ-ɏ][A-Za-z0-9À-ɏ .'’\-]*/g, '$1')
  .replace(/\s*[（(]\s*[A-Za-zÀ-ɏ][A-Za-z0-9À-ɏ .'’\-]*[）)]/g, '');
// 「20/○○街道」「○○通り/32」の道路番号を外す（読み上げで邪魔なので）
const stripRefs = (t) => t && t.replace(/(^|[、。\s先])\d{1,3}\//g, '$1').replace(/\/\d{1,3}(?!\d)/g, '')
  .replace(/その先、?\d{1,3}です。?/g, '').replace(/、\d{1,3}です。/g, 'です。');
function cleanManeuver(m) {
  for (const k of ['instruction', 'verbal_transition_alert_instruction', 'verbal_pre_transition_instruction', 'verbal_post_transition_instruction']) m[k] = useCommonNames(stripRefs(stripRomaji(m[k])));
  return m;
}

function prepareTrip(trip) {
  let offset = 0;
  const legs = trip.legs.map((leg) => {
    const shape = decode6(leg.shape);
    const cum = [0];
    for (let i = 1; i < shape.length; i++) cum.push(cum[i - 1] + haversine(shape[i - 1], shape[i]));
    const L = { leg, shape, cum, offset, maneuvers: leg.maneuvers.map((m) => cleanManeuver({ ...m, flags: [] })) };
    offset += shape.length;
    return L;
  });
  const turns = legs.reduce((n, L) => n + L.maneuvers.filter((m) => TURNS.has(m.type)).length, 0);
  return { trip, legs, shape: legs.flatMap((l) => l.shape), twoStage: [], turns };
}

// 目的地の手前で原付を停めることになった理由
const WALK_REASON = {
  service: 'この先は管理用の道・林道で、一般車両は入れないことが多いため',
  isolated: '目的地のそばの道が、原付で走れる道とつながっていないため（山道・砂利道・私道など）',
};

// ===== 原付向け解析 =====
const RIGHT_TURNS = new Set([10, 11]); // 右折・鋭角右折
const TURNS = new Set([10, 11, 12, 13, 14, 15]); // 右左折・Uターン（「斜め」と分岐は数えない）

const traceCache = new Map();
async function analyze(route) {
  if (traceCache.size > 60) traceCache.clear();
  route.twoStage = [];
  route.bigKm = { main: 0, sub: 0 }; // 大通りを走る距離（main: 国道クラス trunk/primary、sub: 県道クラス secondary）
  let traceOk = true;
  route.uturns = 0;
  for (const [k, L] of route.legs.entries()) {
    let edges = [];
    try {
      // 経由点の所で引き返している（行き止まりや脇道に置いた）所の数。ふつうの鋭い曲がり角は数えない（同じ点が続く所だけ）
      route.uturns += uturnIdx(L.shape).filter((i) => i < L.shape.length - 1 && haversine(L.shape[i], L.shape[i + 1]) < 0.5).length;
      edges = await traceLeg(L);
    } catch (e) { console.warn('trace_attributes', e); traceOk = false; }
    // 最後の区間の「管理用の道・林道」の長さ（一般の車両が入れないことが多い）
    if (L === route.legs.at(-1)) {
      route.serviceTail = 0;
      for (let k = edges.length - 1; k >= 0 && /^(service_road|track|parking_aisle|driveway|alley)$/.test(edges[k].use); k--) route.serviceTail += edges[k].length || 0;
    }
    for (const e of edges) {
      if (/^(trunk|primary)$/.test(e.road_class)) route.bigKm.main += e.length || 0;
      else if (e.road_class === 'secondary') route.bigKm.sub += e.length || 0;
    }
    if (settings.vehicle !== '1') continue;
    for (const m of L.maneuvers) {
      if (!RIGHT_TURNS.has(m.type)) continue;
      const idx = m.begin_shape_index;
      // 交差点に入る直前の道路
      const approach = edges.filter((e) => e.begin_shape_index < idx).pop();
      if (!approach || approach.use === 'ramp') continue;
      const lanes = approach.lane_count || 0;
      if (lanes >= 3) {
        m.flags.push('two-stage');
        route.twoStage.push({ m, latlng: L.shape[idx], lanes, road: (approach.names || [])[0] || '', view: approachView(L.shape, idx), exitPoly: exitPolygon(L.shape, idx) });
      }
    }
  }
  route.analyzed = traceOk;
}

// 区間の道路の情報（車線数・道路の種類・トンネル/橋など）。
// ふつうはルートの線をそのままたどる（edge_walk）。経由点の所は線が数 m 飛んだり引き返したりして、それだと失敗するので、
// そのときは地図に合わせるやり方（map_snap）で 1 回だけ調べ直す。同じ点が続く所は 1 つにして頼み、点の番号を元に戻す
const TRACE_ATTRS = ['edge.lane_count', 'edge.names', 'edge.begin_shape_index', 'edge.end_shape_index', 'edge.use', 'edge.tunnel', 'edge.bridge', 'edge.length', 'edge.road_class'];
async function traceLeg(L) {
  const keep = [];
  for (let i = 0; i < L.shape.length; i++) if (!i || haversine(L.shape[i], L.shape[keep.at(-1)]) >= 0.5) keep.push(i);
  const poly = keep.length === L.shape.length ? L.leg.shape : encode6(keep.map((i) => L.shape[i]));
  const last = L.shape.length - 1;
  if (traceCache.get(poly) !== 'snap') {
    try {
      const j = traceCache.get(poly) || await valhalla('/trace_attributes', { encoded_polyline: poly, shape_match: 'edge_walk', costing: 'motor_scooter', filters: { attributes: TRACE_ATTRS, action: 'include' } });
      traceCache.set(poly, j);
      return (j.edges || []).map((x) => ({ ...x, begin_shape_index: keep[x.begin_shape_index] ?? last, end_shape_index: keep[x.end_shape_index] ?? last }));
    } catch (err) {
      if (!err.fatal) throw err;
      traceCache.set(poly, 'snap'); // 次からはすぐ map_snap で
    }
  }
  // map_snap: 返ってくる道の番号は Valhalla が作り直した線の番号なので、こちらの各点がどの道に乗ったか（matched_points）から決める。
  // 長いルートは 3000 点ずつに分けて頼む
  const edges = [];
  for (let a = 0; a < keep.length - 1; a += 2999) {
    const part = keep.slice(a, a + 3000);
    const pp = encode6(part.map((i) => L.shape[i]));
    const key = 'snap:' + pp;
    const j = traceCache.get(key) || await valhalla('/trace_attributes', { encoded_polyline: pp, shape_match: 'map_snap', costing: 'motor_scooter', filters: { attributes: [...TRACE_ATTRS, 'matched.edge_index'], action: 'include' } });
    traceCache.set(key, j);
    const first = [], lastOf = [];
    (j.matched_points || []).forEach((m, i) => { const k = m.edge_index; if (k == null || !j.edges?.[k]) return; first[k] ??= part[i]; lastOf[k] = part[i]; });
    let prev = part[0];
    for (const [k, x] of (j.edges || []).entries()) {
      const b = first[k] ?? prev, e = lastOf[k] ?? b;
      edges.push({ ...x, begin_shape_index: b, end_shape_index: e });
      prev = e;
    }
  }
  return edges;
}

// 右折した先の道の入口（交差点から 8〜25m）をふさぐ小さな四角形
function exitPolygon(shape, idx) {
  let a = null, b = null;
  for (let k = idx + 1; k < shape.length; k++) {
    const d = haversine(shape[idx], shape[k]);
    if (!a && d >= 8) a = shape[k];
    if (d >= 25) { b = shape[k]; break; }
  }
  return a && b ? bufferPolygon([a, b], 6) : null;
}

// ===== 経由点・ルート指定 =====
// 経由点: 止まらずに通るだけの点（Valhalla の type: 'through'）。経由地（止まる所・区間が分かれる）とは別に持つ
// places.through の 1 つ = {lat, lon, leg, name?, heading?, imported?, ti?}
//   leg: 原付の何番目の区間に入るか（出発地 → 最初の経由地 が 0）。配列は leg の順、同じ leg の中は通る順に並べておく
const MAX_THROUGH = 10;  // 手で置ける数（長押し・線のドラッグ）
const MAX_IMPORT = 24;   // GPX・URL から作る数（地点が多すぎると Valhalla が重い・断られる）
var routeLock = false;   // ルート固定: ナビで外れても検索し直さず、ルートに戻る向きを案内する
var gpxTrack = null;     // 読み込んだ GPX の線 {name, pts, fixed}。fixed: この線そのものをルートにする（planGpx）
var singleRoute = false; // 点の少ない GPX・URL から読み込んだ: 候補を 1 本だけにする
var throughMarkers = [];
var throughListOpen = false;

// 原付で止まる地点 [出発地, 経由地…, 原付の終点]（出発地が決まっていなければ null が入る）
function rideStops() {
  if (!places.to) return null;
  const plan = tripPlan();
  if (plan.error) return null;
  return [startPlace(), ...plan.ride.slice(0, -1), plan.walk ? plan.ride.at(-1) : places.park || places.to];
}
function legCount() { return (rideStops()?.length || 2) - 1; }
// 区間の数が変わったとき（経由地を消したなど）にはみ出した経由点を最後の区間に寄せて、leg の順に並べ直す
function normThrough() {
  const n = legCount();
  for (const t of places.through) t.leg = Math.max(0, Math.min(n - 1, t.leg || 0));
  places.through = places.through.map((t, i) => [t, i]).sort((a, b) => a[0].leg - b[0].leg || a[1] - b[1]).map(([t]) => t);
}
// 止まる地点の間に、その区間の経由点を差し込む
function withThrough(stops, through, noHeading) {
  const out = [stops[0]];
  for (let k = 0; k < stops.length - 1; k++) {
    for (const t of through) if (t.leg === k) out.push({ lat: t.lat, lon: t.lon, through: true, ...(t.heading != null && !noHeading ? { heading: t.heading } : {}) });
    out.push(stops[k + 1]);
  }
  return out;
}

// 表示中のルートの上の位置から、経由点を入れる場所（区間と順番）を決める。maxD より離れていたら null
function routeInsertPos(pt, maxD = Infinity) {
  if (!current || current.legs.length !== legCount()) return null;
  // 往復などで行きと帰りが同じ道を通るときは、先の区間（行き）に入れる
  const per = current.legs.map((L) => nearestOnLine(pt, L.shape));
  const dMin = Math.min(...per.map((n) => n.d));
  if (dMin > maxD) return null;
  const k = per.findIndex((n) => n.d <= dMin + 10);
  const L = current.legs[k], i = per[k].i;
  const n = { i: L.offset + i };
  // 同じ区間の経由点が、ルートのどこにあるか（前の経由点より先から探す。往復で同じ道を通っても取り違えない）
  let from = 0, before = 0;
  for (const t of places.through.filter((x) => x.leg === k)) {
    from = nearestOnLine([t.lat, t.lon], L.shape, from).i;
    if (from < i) before++;
  }
  return { leg: k, index: places.through.filter((x) => x.leg < k).length + before, gi: n.i };
}
// ルートから離れた所は、遠回りがいちばん少なくなる所に入れる（直線距離で）
function throughInsertPos(pt) {
  normThrough();
  // 往復などで、ある区間はもうここを通っていて別の区間は通っていないときは、通っていない区間を変えたいはず
  let allowed = null;
  if (current && current.legs.length === legCount()) {
    const on = current.legs.map((L) => nearestOnLine(pt, L.shape).d <= 30);
    if (on.some(Boolean) && !on.every(Boolean)) allowed = on.map((x) => !x);
  }
  if (!allowed) {
    const onRoute = routeInsertPos(pt, 300);
    if (onRoute) return onRoute;
  }
  const stops = rideStops();
  const nLeg = stops ? stops.length - 1 : 1;
  let best = { leg: nLeg - 1, index: places.through.length, cost: Infinity };
  if (!stops || stops.some((p) => !p)) return best;
  let index = 0;
  for (let k = 0; k < nLeg; k++) {
    const seq = [stops[k], ...places.through.filter((t) => t.leg === k), stops[k + 1]].map((p) => [p.lat, p.lon]);
    if (allowed && !allowed[k]) { index += seq.length - 2; continue; }
    for (let j = 0; j < seq.length - 1; j++) {
      const cost = haversine(seq[j], pt) + haversine(pt, seq[j + 1]) - haversine(seq[j], seq[j + 1]);
      if (cost < best.cost) best = { leg: k, index: index + j, cost };
    }
    index += seq.length - 2;
  }
  return best;
}
function addThrough(p, pos) {
  if (gpxTrack?.fixed) return toast('GPX の道順そのままのルートなので、経由点は置けません。変えたいときは「GPX を外す」を押してください', 5000);
  if (places.through.filter((t) => !t.imported).length >= MAX_THROUGH) return toast(`経由点は ${MAX_THROUGH} 個までです。一覧から消してから置いてください`, 4000);
  const at = pos || throughInsertPos([p.lat, p.lon]);
  // 長押しの名前が座標のまま（住所が取れていない）なら、名前なしにして「経由点○」と出す
  places.through.splice(at.index, 0, { lat: p.lat, lon: p.lon, name: /^-?\d/.test(p.name || '') ? '' : p.name || '', leg: at.leg });
  drawPins();
  // 区間が分かれているときは、どの区間に入れたかを知らせる（違えば一覧の ▲▼ で移せる）
  const stops = rideStops();
  if (stops && stops.length > 2) {
    const nm = (q, k) => q?.name || (k ? `経由地${k}` : '出発地');
    const msg = `経由点を「${nm(stops[at.leg], at.leg)} → ${nm(stops[at.leg + 1], at.leg + 1)}」の区間に入れました（違うときは一覧の ▲▼ で移せます）`;
    planRoute({ keepView: true }).then((r) => r && toast(msg, 5000));
  } else if (places.to) planRoute({ keepView: true });
  else toast('経由点を置きました。目的地を決めると、ここを通るルートになります', 4000);
}
function removeThrough(t) {
  places.through = places.through.filter((x) => x !== t);
  drawPins();
  if (places.to) planRoute({ keepView: true }); else if (current) renderThroughBox();
}
// 一覧の ▲▼。区間の先頭（末尾）で押したら、ひとつ前（後）の区間に移す
function moveThrough(i, dir) {
  normThrough();
  const th = places.through, t = th[i], o = th[i + dir];
  if (o && o.leg === t.leg) { th[i] = o; th[i + dir] = t; }
  else if (t.leg + dir >= 0 && t.leg + dir < legCount()) t.leg += dir;
  else return;
  drawPins();
  if (places.to) planRoute({ keepView: true });
}
const throughLabel = (t) => t.name || (t.imported ? 'GPX の点' : '経由点');
function drawThroughPins() {
  throughMarkers.forEach((m) => m.remove());
  throughMarkers = places.through.map((t, i) => {
    // GPX から作った点は数が多いので、番号なしの小さな点にする（地図がごちゃごちゃしないように）
    const m = htmlMarker(t.imported ? '<div class="th-pin imp"></div>' : `<div class="th-pin">${i + 1}</div>`, [t.lat, t.lon], { draggable: true });
    let dragged = false;
    m.on('dragstart', () => (dragged = true));
    m.on('dragend', () => {
      const { lat, lng } = m.getLngLat();
      Object.assign(t, { lat, lon: lng, imported: false, name: roadNameAt(map.project([lng, lat])) });
      delete t.heading; // 動かした先の道の向きは分からない
      setTimeout(() => (dragged = false));
      drawPins();
      if (places.to && !nav.on) planRoute({ keepView: true });
    });
    m.getElement().onclick = (e) => {
      e.stopPropagation();
      if (dragged || nav.on) return;
      const del = el('button', { textContent: 'この経由点を消す' });
      del.onclick = () => { popup?.remove(); removeThrough(t); };
      openPopup([t.lon, t.lat], el('div', { className: 'menu' }, el('b', { textContent: `${i + 1}. ${throughLabel(t, i)}` }),
        el('small', { textContent: 'ドラッグで動かせます' }), del));
    };
    return m;
  });
}
// 地図に出ている道路名（経由点の一覧で、どこか分かるように）
function roadNameAt(pt) {
  const f = map.queryRenderedFeatures([[pt.x - 30, pt.y - 30], [pt.x + 30, pt.y + 30]])
    .find((x) => /^highway-name/.test(x.layer.id) && (x.properties['name:ja'] || x.properties.name));
  const n = f && (f.properties['name:ja'] || f.properties.name);
  return n ? `${allAliases()[n] || n}付近` : '';
}

function setRouteLock(on, show = true) {
  routeLock = on;
  if (!on) nav.offLocked = false;
  $('#btn-unlock').hidden = !(nav.on && on) || !!gpxTrack?.fixed;
  if (current) renderThroughBox();
  if (show) toast(on ? '🔒 ルートを固定しました。ナビでルートを外れても検索し直さず、ルートに戻る向きを案内します'
    : '🔓 固定をやめました。ナビでルートを外れたら、まだ通っていない経由点を通るように検索し直します', 5000);
}
$('#btn-unlock').onclick = () => setRouteLock(false);

// ルートシートの「経由点・固定」の欄
function renderThroughBox() {
  const box = $('#through');
  const th = places.through;
  const lockBtn = el('button', { className: 'act', type: 'button', textContent: routeLock ? '🔓 固定をやめる' : '🔒 ルートを固定' });
  lockBtn.onclick = () => setRouteLock(!routeLock);
  if (gpxTrack?.fixed) {
    const off = el('button', { className: 'act', type: 'button', textContent: 'GPX を外す' });
    off.onclick = () => { dropImported(); if (places.to) planRoute(); };
    const warn = { auto: '⚠ 原付が通れない道（高速道路・自動車専用道路など）を通っているかもしれません。標識を確認してください',
      raw: '⚠ 地図の道に合わせられない所があり、そこは GPX の線のままです（曲がる案内は出ません）' }[current?.gpxWarn];
    box.replaceChildren(
      el('div', { className: 'rp-line' }, el('b', { textContent: `📂 ${gpxTrack.name}：GPX の道順そのまま` }), off),
      el('div', { className: 'rp-line' }, el('span', { className: 'rp-lock on', textContent: '🔒 固定：ナビでルートを外れても検索し直さず、ルートに戻る向きを案内します' })),
      ...(warn ? [el('div', { className: 'rp-line rp-warn', textContent: warn })] : []));
    box.hidden = false;
    return;
  }
  if (!th.length && !routeLock && !gpxTrack) {
    box.replaceChildren(el('div', { className: 'rp-line rp-hint' },
      el('span', { textContent: '通りたい道は、地図を長押し →「ここを通る」か、ルートの線をドラッグ（スマホは線を少し押さえてから）' }), lockBtn));
    box.hidden = false;
    return;
  }
  const rows = [];
  const head = el('div', { className: 'rp-line' }, el('b', { textContent: `📍 経由点 ${th.length}個` }));
  if (th.length) {
    const open = el('button', { className: 'act', type: 'button', textContent: throughListOpen ? '一覧を閉じる' : '一覧・並べ替え' });
    open.onclick = () => { throughListOpen = !throughListOpen; renderThroughBox(); };
    const clear = el('button', { className: 'act', type: 'button', textContent: '全部消す' });
    clear.onclick = () => { places.through = []; drawPins(); if (places.to) planRoute({ keepView: true }); };
    head.append(open, clear);
  }
  rows.push(head);
  rows.push(el('div', { className: 'rp-line' },
    el('span', { className: routeLock ? 'rp-lock on' : 'rp-lock', textContent: routeLock ? '🔒 固定中：ナビでルートを外れても検索し直さず、戻る向きを案内' : '固定していません（外れたら検索し直す）' }), lockBtn));
  if (th.length && current?.uturns) rows.push(el('div', { className: 'rp-line rp-warn', textContent: `⚠ 道の途中で引き返す所が ${current.uturns}か所あります。経由点が行き止まりや脇道の上にあるかもしれません（ドラッグで通りたい道の上に動かせます）` }));
  if (singleRoute) {
    const off = el('button', { className: 'act', type: 'button', textContent: '読み込みをやめる' });
    off.onclick = () => { dropImported(); if (places.to) planRoute({ keepView: true }); };
    rows.push(el('div', { className: 'rp-line rp-hint' }, el('span', { textContent: '読み込んだ点を結ぶルート 1 本だけを出しています' }), off));
  }
  if (throughListOpen && th.length) {
    const stops = rideStops();
    const nLeg = legCount();
    th.forEach((t, i) => {
      // 経由地で区切られているときは、どの経由地の後かを出す
      if (nLeg > 1 && (i === 0 || th[i - 1].leg !== t.leg)) rows.push(el('div', { className: 'th-sep', textContent: `▸ ${stops?.[t.leg]?.name || (t.leg ? `経由地${t.leg}` : '出発地')} から` }));
      const up = el('button', { type: 'button', textContent: '▲', title: '前へ', disabled: i === 0 && t.leg === 0 });
      const down = el('button', { type: 'button', textContent: '▼', title: '後ろへ', disabled: i === th.length - 1 && t.leg === nLeg - 1 });
      const rm = el('button', { type: 'button', textContent: '✕', title: '消す' });
      up.onclick = () => moveThrough(i, -1);
      down.onclick = () => moveThrough(i, 1);
      rm.onclick = () => removeThrough(t);
      const name = el('span', { className: 'nm', textContent: `${i + 1}. ${throughLabel(t, i)}` });
      name.onclick = () => flyTo([t.lat, t.lon], 16);
      rows.push(el('div', { className: 'th-row' }, name, up, down, rm));
    });
  }
  box.replaceChildren(...rows);
  box.hidden = false;
}

// ナビの再検索に渡す「まだ通っていない経由点」（区間の番号は今いる区間を 0 にずらす）
function remainingThrough(through) {
  const out = [];
  const L = current.legs[nav.legIdx];
  let from = 0;
  for (const t of through) {
    if (t.leg < nav.legIdx) continue;
    if (t.leg === nav.legIdx) {
      from = nearestOnLine([t.lat, t.lon], L.shape, from).i;
      if (from <= nav.lastIdx) continue; // もう通った
    }
    out.push({ ...t, leg: t.leg - nav.legIdx });
  }
  return out;
}

// ナビ: 今いる所に一番近いルート上の点。直前の位置の近くから探す（逆走や並行道路での誤スナップを減らす）
// 見つからなければ、少し前から「離れた距離ぶん先」までを探す。全部から探すと、往復ルートで帰り道に乗ったことになって、いきなり到着してしまう
function navNearest(pt, L) {
  const near = nearestOnLine(pt, L.shape, nav.lastIdx - 5, nav.lastIdx + 400);
  if (near.d <= 40) return near;
  const i0 = Math.min(nav.lastIdx, L.shape.length - 1);
  const base = L.cum[i0];
  const reach = base + 2000 + 2 * haversine(pt, L.shape[i0]);
  let a = i0, b = i0;
  while (a > 0 && base - L.cum[a] < 1000) a--;
  while (b < L.shape.length - 1 && L.cum[b] < reach) b++;
  const wide = nearestOnLine(pt, L.shape, a, b + 1);
  return wide.d < near.d ? wide : near;
}

// ---- ルートの線をドラッグして経由点を足す ----
// パソコン: 線を押してそのまま動かす。スマホ: 線を 0.3 秒押さえて（ブルッとしたら）動かす。ふつうに触ると地図が動く
let rDrag = null, rTouch = null;
function routeDragStart(e) {
  if (nav.on || !current || rDrag || current.gpxFixed) return false;
  const pos = routeInsertPos([e.lngLat.lat, e.lngLat.lng]);
  if (!pos) return false;
  rDrag = { pos, start: e.point, moved: false, lngLat: null };
  return true;
}
function routeDragMove(e) {
  if (!rDrag) return;
  if (!rDrag.moved && Math.hypot(e.point.x - rDrag.start.x, e.point.y - rDrag.start.y) < 6) return;
  rDrag.moved = true;
  rDrag.lngLat = e.lngLat;
  popup?.remove();
  // つかんだ所の前後 300m をつないだ点線で、引き直したらどうなるかの目安を出す
  const sh = current.shape, g = rDrag.pos.gi;
  let a = g, b = Math.min(g + 1, sh.length - 1), d = 0;
  while (a > 0 && d < 300) { d += haversine(sh[a], sh[a - 1]); a--; }
  d = 0;
  while (b < sh.length - 1 && d < 300) { d += haversine(sh[b], sh[b + 1]); b++; }
  setOverlay('dragLine', fc([lineFeature([sh[a], [e.lngLat.lat, e.lngLat.lng], sh[b]])]));
}
function routeDragEnd() {
  const d = rDrag;
  rDrag = null;
  if (!d) return;
  setOverlay('dragLine', fc([]));
  map.dragPan.enable();
  map.getCanvas().style.cursor = '';
  if (!d.moved || !d.lngLat) return;
  const { lat, lng } = d.lngLat;
  addThrough({ lat, lon: lng, name: roadNameAt(map.project(d.lngLat)) }, d.pos);
}
map.on('mousedown', 'route-hit', (e) => {
  if (e.originalEvent.button !== 0 || !routeDragStart(e)) return;
  e.preventDefault(); // 地図を動かさない
  map.getCanvas().style.cursor = 'grabbing';
});
map.on('mousemove', routeDragMove);
map.on('mouseup', routeDragEnd);
addEventListener('mouseup', () => { if (rDrag && !rDrag.touch) routeDragEnd(); });
map.on('mouseenter', 'route-hit', () => { if (!nav.on && !rDrag && !current?.gpxFixed) map.getCanvas().style.cursor = 'grab'; });
map.on('mouseleave', 'route-hit', () => { if (!rDrag) map.getCanvas().style.cursor = ''; });
map.on('touchstart', 'route-hit', (e) => {
  if (nav.on || e.originalEvent.touches.length !== 1) return;
  clearTimeout(rTouch?.timer);
  const ev = e;
  rTouch = {
    start: e.point,
    timer: setTimeout(() => {
      if (!routeDragStart(ev)) return;
      rDrag.touch = true;
      map.dragPan.disable(); // ここから先は地図を動かさずに線を引っぱる
      navigator.vibrate?.(30);
    }, 300),
  };
});
map.on('touchmove', (e) => {
  if (rDrag?.touch) return routeDragMove(e);
  if (rTouch && Math.hypot(e.point.x - rTouch.start.x, e.point.y - rTouch.start.y) > 10) { clearTimeout(rTouch.timer); rTouch = null; }
});
for (const ev of ['touchend', 'touchcancel']) map.on(ev, () => { clearTimeout(rTouch?.timer); rTouch = null; if (rDrag?.touch) routeDragEnd(); });

// ---- GPX・URL からルートを読み込む ----
$('#btn-gpx').onclick = () => $('#gpx-file').click();
$('#gpx-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // 同じファイルをもう一度選べるように
  if (file) importGpx(await file.text(), file.name);
};
function importGpx(text, fileName = '') {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return toast('GPX ファイルを読めませんでした', 4000);
  const get = (tag) => [...doc.getElementsByTagNameNS('*', tag)].map((e) => [+e.getAttribute('lat'), +e.getAttribute('lon')]);
  // トラック（走った跡などの細かい点）がなければルート（曲がり角などの点）
  let pts = get('trkpt'), dense = true;
  if (pts.length < 2) { pts = get('rtept'); dense = false; }
  pts = pts.filter(([a, o]) => Number.isFinite(a) && Number.isFinite(o) && Math.abs(a) <= 90 && Math.abs(o) <= 180);
  pts = pts.filter((p, i) => !i || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  if (pts.length < 2) return toast('GPX にルートの点（trkpt / rtept）が見つかりませんでした', 5000);
  const title = [...doc.getElementsByTagNameNS('*', 'name')].map((e) => e.textContent.trim()).find(Boolean) || fileName.replace(/\.gpx$/i, '') || 'GPX';
  importRoute(pts, { name: title, dense });
}
// ?route=緯度,経度;緯度,経度;… （最初が出発地、最後が目的地、間が経由点）
function receiveRouteParam() {
  const q = new URLSearchParams(location.search).get('route');
  if (!q) return;
  history.replaceState(null, '', location.pathname + location.hash); // 再読み込みでまた読まないように
  const pts = q.split(/[;|]/).map((s) => s.split(',').map(Number))
    .filter((a) => a.length >= 2 && Number.isFinite(a[0]) && Number.isFinite(a[1]) && Math.abs(a[0]) <= 90 && Math.abs(a[1]) <= 180);
  if (pts.length < 2) return toast('route= の地点を読めませんでした（緯度,経度;緯度,経度;… の形で）', 6000);
  importRoute(pts.map((a) => a.slice(0, 2)), { name: '指定ルート', dense: false });
}

// 線を少ない点で表す（ダグラス・ポイカー法）。残す点の番号を返す
function simplifyIdx(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0, mi = -1;
    for (let i = a + 1; i < b; i++) { const d = segDist(pts[i], pts[a], pts[b]).d; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return [...keep.keys()].filter((i) => keep[i]);
}
const cumDist = (pts) => pts.reduce((c, p, i) => (c.push(i ? c[i - 1] + haversine(pts[i - 1], p) : 0), c), []);
// 点 i での線の向き（前後 20m の点から）
function trackHeading(pts, cum, i) {
  let a = i, b = i;
  while (a > 0 && cum[i] - cum[a] < 20) a--;
  while (b < pts.length - 1 && cum[b] - cum[i] < 20) b++;
  return a === b ? null : Math.round((bearing(pts[a], pts[b]) + 360) % 360);
}
// 読み込んだ点から経由点を作る
function throughFromTrack(pts, cum, i, dense) {
  const h = dense ? trackHeading(pts, cum, i) : null;
  return { lat: pts[i][0], lon: pts[i][1], leg: 0, imported: true, ti: i, ...(h != null ? { heading: h } : {}) };
}
// 経由点にする点を選ぶ。dense（GPX のトラック）は、線の形が残る角の点を選んで、その間の真ん中（まっすぐな所）に置く。
// 角（交差点）にそのまま置くと、交差する道のほうに吸い付くことがあるため
function pickThrough(pts, dense, max = MAX_IMPORT) {
  const cum = cumDist(pts);
  let idx;
  if (!dense) {
    idx = pts.map((p, i) => i).slice(1, -1);
    if (idx.length > max) {
      let tol = 30, keep;
      do { keep = simplifyIdx(pts, tol); tol *= 1.5; } while (keep.length - 2 > max);
      idx = keep.slice(1, -1);
    }
  } else {
    let tol = 20, keep;
    do { keep = simplifyIdx(pts, tol); tol *= 1.4; } while (keep.length - 1 > max);
    idx = [];
    for (let k = 0; k < keep.length - 1; k++) {
      const [a, b] = [keep[k], keep[k + 1]];
      if (cum[b] - cum[a] < 60) continue;
      const half = (cum[a] + cum[b]) / 2;
      let m = a;
      while (m < b && cum[m] < half) m++;
      idx.push(m);
    }
  }
  // 出発地・目的地・ほかの経由点に近すぎる点は外す
  const out = [];
  for (const i of idx) {
    if (haversine(pts[i], pts[0]) < 80 || haversine(pts[i], pts.at(-1)) < 80) continue;
    if (out.length && cum[i] - cum[out.at(-1)] < 80) continue;
    out.push(i);
  }
  return out.map((i) => throughFromTrack(pts, cum, i, dense));
}
async function importRoute(pts, { name, dense }) {
  if (nav.on) return toast('ナビ中は読み込めません');
  // 経由地・駐車場・歩きの設定はやめて、出発地 → 目的地 の 1 区間に
  places.vias = [];
  $('#vias').replaceChildren();
  setMode($('#mode-to'), 'moped');
  setPark(null, false);
  const loop = haversine(pts[0], pts.at(-1)) < 100;
  setPlace('from', { lat: pts[0][0], lon: pts[0][1], name: `${name}の始点` }, $('#from'));
  setPlace('to', { lat: pts.at(-1)[0], lon: pts.at(-1)[1], name: loop ? `${name}の始点（一周）` : `${name}の終点` }, $('#to'));
  // トラック（細かい点）: その線そのものがルート。ルート（点が少ない）: 点を経由点にして、結ぶルートを 1 本だけ
  places.through = dense ? [] : pickThrough(pts, false);
  gpxTrack = dense ? { name, pts, fixed: true } : null;
  singleRoute = !dense;
  setOverlay('gpx', fc(gpxTrack ? [lineFeature(pts)] : []));
  throughListOpen = false;
  routeLock = true; // 読み込んだルートは最初から固定
  drawPins();
  toast(dense ? `「${name}」を読み込みました。GPX の道順をそのままルートにしています…` : `「${name}」を読み込みました（経由点 ${places.through.length}個）。点を結ぶルートを出しています…`, 15000);
  await planRoute();
}
// 読み込んだルート（GPX の線と、読み込みで作った経由点）をやめて、ふつうの検索に戻す
function dropImported() {
  if (!gpxTrack && !singleRoute && !places.through.some((t) => t.imported)) return;
  if (gpxTrack?.fixed) routeLock = false;
  gpxTrack = null;
  singleRoute = false;
  setOverlay('gpx', fc([]));
  places.through = places.through.filter((t) => !t.imported);
  drawPins();
}

// GPX の線そのものを 1 本のルートにする。Valhalla の trace_route で地図の道に合わせて、曲がる案内も作る
async function planGpx(opts = {}) {
  const my = ++planSeq;
  if (!opts.quiet) toast('GPX の道順を地図の道に合わせています…', 20000);
  try {
    const trip = await traceTrip(gpxTrack.pts);
    if (my !== planSeq) return;
    const r = prepareTrip(trip);
    Object.assign(r, { plan: { vias: [], through: [] }, gpxFixed: true, gpxWarn: trip.warn });
    await analyze(r);
    if (my !== planSeq) return;
    walkPlan = null;
    candidates = [r];
    $('#toast').hidden = true;
    selectRoute(0, !opts.keepView);
    return r;
  } catch (e) {
    planRoute.lastError = e;
    if (my === planSeq) toast('GPX の道順を地図の道に合わせられませんでした: ' + e.message, 6000);
  }
}
// GPX の点を地図の道に合わせた 1 本の区間。長いときは 3000 点ずつ頼んでつなぐ。
// 原付で合わせられない所は車で、それもだめな所は GPX の線のまま（曲がる案内なし）
async function traceTrip(pts) {
  const p = pts.filter((q, i) => !i || haversine(q, pts[i - 1]) >= 1);
  const legs = [];
  let warn = '';
  for (let a = 0; a < p.length - 1; a += 2999) {
    const part = p.slice(a, a + 3000);
    let trip = null;
    for (const costing of ['motor_scooter', 'auto']) {
      try {
        trip = (await valhalla('/trace_route', {
          encoded_polyline: encode6(part), shape_match: 'map_snap', costing,
          costing_options: { [costing]: { top_speed: +settings.speed } },
          directions_options: { language: 'ja-JP', units: 'kilometers' },
        })).trip;
        if (costing !== 'motor_scooter') warn = warn || 'auto';
        break;
      } catch (e) { if (!e.fatal) throw e; }
    }
    if (!trip) {
      const len = cumDist(part).at(-1), time = len / (+settings.speed / 3.6);
      const end = part.length - 1;
      trip = { legs: [{ shape: encode6(part), summary: { length: len / 1000, time }, maneuvers: [
        { type: 1, instruction: 'GPX の線に沿って進みます', begin_shape_index: 0, end_shape_index: end, length: len / 1000, time },
        { type: 4, instruction: '目的地です', begin_shape_index: end, end_shape_index: end, length: 0, time: 0 }] }] };
      warn = 'raw';
    }
    legs.push(...trip.legs);
  }
  // 途中で区間が分かれて返ってきても（線が途切れている所など）、1 本につなぐ
  const leg = legs.reduce((x, y) => joinLegs(x, y));
  return { legs: [leg], summary: { length: leg.summary.length, time: leg.summary.time }, warn };
}

// ===== ルート沿いのガソリンスタンド・休憩場所・日の入り =====
// スタンド・道の駅・コンビニ・トイレは、駐車場と同じ地図データのサーバー（Overpass）から取る。
// ルートが通る 約 2km 四方のマス（POI_G 度）ごとに取って端末に 2 週間覚えておき、別のルートやナビの再検索でも使い回す
const POI_G = 0.02;
const POI_TTL = 14 * 24 * 3600 * 1000;
const poiTiles = load('poiTiles', {}); // "緯度マス,経度マス" → {t, items: [{k, n, lat, lon, b}]}  k: fuel / eki（道の駅）/ conv / wc
const FUEL_GAP = 30000; // これより長くスタンドがない区間は注意を出す（m）
const POI_NEAR = { fuel: 300, eki: 500, conv: 150, wc: 150 }; // ルートからこれ以内のものだけ使う（m）
const POI_KIND = { fuel: 'ガソリンスタンド', eki: '道の駅', conv: 'コンビニ', wc: 'トイレ' };
const tileKey = (lat, lon) => `${Math.floor(lat / POI_G)},${Math.floor(lon / POI_G)}`;
// ルートの近く（300m）にかかるマス
function routeTiles(shape) {
  const keys = new Set();
  const m = 0.003; // 約 300m
  let last = null;
  for (const p of shape) {
    if (last && haversine(last, p) < 100) continue;
    last = p;
    for (const dy of [-m, 0, m]) for (const dx of [-m, 0, m]) keys.add(tileKey(p[0] + dy, p[1] + dx));
  }
  if (shape.length) { const p = shape.at(-1); keys.add(tileKey(p[0], p[1])); }
  return [...keys];
}
function poiKind(t) {
  if (t.amenity === 'fuel') return /^(private|no)$/.test(t.access || '') ? null : 'fuel';
  // 道の駅は名前が「道の駅」で始まるものだけ（「〜温泉（P は道の駅 P）」のような名前を拾わないように）
  if (/^\s*道の駅/.test(t.name || '') && !/^(bus_stop|platform)$/.test(t.highway || '') && !t.public_transport && !t.railway) return 'eki';
  if (t.shop === 'convenience') return 'conv';
  if (t.amenity === 'toilets') return /^(private|no|customers)$/.test(t.access || '') ? null : 'wc';
  return null;
}
async function fetchPoiTiles(keys) {
  for (let s = 0; s < keys.length; s += 60) {
    const part = keys.slice(s, s + 60);
    const body = part.map((k) => {
      const [y, x] = k.split(',').map(Number);
      const b = `${(y * POI_G).toFixed(4)},${(x * POI_G).toFixed(4)},${((y + 1) * POI_G).toFixed(4)},${((x + 1) * POI_G).toFixed(4)}`;
      return `nwr[amenity=fuel](${b});nwr[shop=convenience](${b});nwr[amenity=toilets](${b});nwr["name"~"道の駅"](${b});`;
    }).join('');
    const elements = await overpassQuery(`[out:json][timeout:60];(${body});out center tags;`);
    if (!elements) return false;
    const now = Date.now();
    for (const k of part) poiTiles[k] = { t: now, items: [] };
    for (const e of elements) {
      const t = e.tags || {};
      const k = poiKind(t);
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
      if (!k || lat == null) continue;
      const tile = poiTiles[tileKey(lat, lon)];
      if (!tile || tile.t !== now) continue;
      const item = { k, n: (t.name || t.brand || '').split(';')[0].trim(), lat: +lat.toFixed(6), lon: +lon.toFixed(6), ...(t.brand && t.brand !== t.name ? { b: t.brand } : {}) };
      // 同じ場所に点と区画の両方が登録されているものは 1 つに
      if (!tile.items.some((o) => o.k === item.k && haversine([o.lat, o.lon], [lat, lon]) < 40)) tile.items.push(item);
    }
  }
  // 古いマスから消して、覚えておくのは 300 マスまで
  const all = Object.keys(poiTiles).sort((a, b) => poiTiles[a].t - poiTiles[b].t);
  for (const k of all.slice(0, Math.max(0, all.length - 300))) delete poiTiles[k];
  save('poiTiles', poiTiles);
  return true;
}
// ルートの上の位置（出発からの距離 m）つきの、ルート沿いの場所
async function loadRoutePois(route) {
  if (route.pois) return route.pois;
  const keys = routeTiles(route.shape);
  const fresh = (k) => poiTiles[k] && Date.now() - poiTiles[k].t < POI_TTL;
  const missing = keys.filter((k) => !fresh(k));
  if (missing.length && !await fetchPoiTiles(missing)) return null;
  const cum = [0];
  for (let i = 1; i < route.shape.length; i++) cum.push(cum[i - 1] + haversine(route.shape[i - 1], route.shape[i]));
  const items = [];
  for (const k of keys) for (const x of poiTiles[k]?.items || []) {
    if (items.includes(x)) continue;
    const n = nearestOnLine([x.lat, x.lon], route.shape);
    if (n.d > POI_NEAR[x.k]) continue;
    items.push({ ...x, off: Math.round(n.d), at: cum[n.i] + n.t * ((cum[n.i + 1] ?? cum[n.i]) - cum[n.i]) });
  }
  items.sort((a, b) => a.at - b.at);
  const total = cum.at(-1);
  // スタンドがない長い区間（出発地 → 最初のスタンド、スタンドの間、最後のスタンド → 目的地）
  const fuelAt = items.filter((x) => x.k === 'fuel').map((x) => x.at);
  const stops = [0, ...fuelAt, total];
  const gaps = [];
  for (let i = 0; i < stops.length - 1; i++) if (stops[i + 1] - stops[i] >= FUEL_GAP) gaps.push({ from: stops[i], to: stops[i + 1] });
  // 休憩の目安: 走り始めてから 1 時間ごとに、その前後（-20 分〜+10 分）の道の駅 > コンビニ > トイレ
  const T = route.trip.summary.time, rest = [];
  for (let h = 1; h * 3600 < T - 15 * 60; h++) {
    const pos = (s) => total * Math.min(1, Math.max(0, s / T));
    const lo = pos(h * 3600 - 20 * 60), hi = pos(h * 3600 + 10 * 60), target = pos(h * 3600);
    const cand = items.filter((x) => x.k !== 'fuel' && x.at >= lo && x.at <= hi);
    const rank = { eki: 0, conv: 1, wc: 2 };
    cand.sort((a, b) => rank[a.k] - rank[b.k] || Math.abs(a.at - target) - Math.abs(b.at - target));
    if (cand[0]) rest.push({ ...cand[0], hour: h });
  }
  route.pois = { items, gaps, rest, total, fuel: fuelAt.length };
  return route.pois;
}
// 地図に出すもの: スタンド全部・道の駅全部・休憩の目安の場所（コンビニ・トイレは目安になったものだけ。全部出すとごちゃごちゃするので）
function drawRoutePois() {
  const P = settings.showPois !== false && current?.pois;
  const restSet = new Set((P?.rest || []).map((r) => `${r.lat},${r.lon}`));
  const feats = !P ? [] : P.items.filter((x) => x.k === 'fuel' || x.k === 'eki' || restSet.has(`${x.lat},${x.lon}`)).map((x) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [x.lon, x.lat] },
    properties: { k: x.k === 'fuel' ? 'fuel' : 'rest', label: x.k === 'fuel' ? '給' : '休', lat: x.lat, lon: x.lon },
  }));
  setOverlay('pois', fc(feats));
}
function poiPopup(x) {
  const box = el('div', { className: 'menu' },
    el('b', { textContent: x.n || POI_KIND[x.k] }),
    el('small', { textContent: [POI_KIND[x.k], x.b, `出発から約${fmtDist(x.at)}`, x.off > 20 ? `ルートから${fmtDist(x.off)}` : ''].filter(Boolean).join('・') }));
  // GPX の道順そのままのルートは変えられないので、寄り道は出さない
  if (current && !current.gpxFixed) {
    const go = el('button', { textContent: 'ここに寄る（経由地にする）' });
    go.onclick = () => { popup?.remove(); addViaField({ lat: x.lat, lon: x.lon, name: x.n || POI_KIND[x.k] }); drawPins(); planRoute({ keepView: true }); };
    box.append(go);
  }
  box.insertAdjacentHTML('beforeend', svLink(x.lat, x.lon));
  openPopup([x.lon, x.lat], box);
}
for (const layer of ['poi-dot', 'poi-label']) {
  map.on('click', layer, (e) => {
    const { lat, lon } = e.features[0].properties;
    const x = current?.pois?.items.find((i) => i.lat === lat && i.lon === lon);
    if (x) poiPopup(x);
  });
  map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
}
// ルートを選んだら、少し待ってから（候補を次々に押したときに何回も頼まないように）裏で調べる
let poiTimer = null;
function schedulePois(route) {
  clearTimeout(poiTimer);
  drawRoutePois();
  if (route.pois || route.poisFailed) return;
  route.poisLoading = true;
  poiTimer = setTimeout(async () => {
    const p = await loadRoutePois(route).catch(() => null);
    route.poisLoading = false;
    if (!p) route.poisFailed = true;
    if (current !== route) return;
    drawRoutePois();
    renderSheet(candidates.indexOf(route));
  }, 800);
}
// シートの「スタンド・休憩」の欄
function renderPoiBox() {
  const box = $('#pois');
  const P = current.pois;
  if (current.poisLoading && !P) { box.replaceChildren(el('div', { className: 'rp-line rp-hint', textContent: '⛽ ルート沿いのスタンド・休憩場所を調べています…' })); box.hidden = false; return; }
  if (current.poisFailed) {
    const again = el('button', { className: 'act', type: 'button', textContent: 'もう一度' });
    again.onclick = () => { current.poisFailed = false; schedulePois(current); renderSheet(candidates.indexOf(current)); };
    box.replaceChildren(el('div', { className: 'rp-line rp-hint' }, el('span', { textContent: '⛽ スタンド・休憩場所を取れませんでした（地図データのサーバーが混んでいます）' }), again));
    box.hidden = false;
    return;
  }
  if (!P) { box.hidden = true; return; }
  const show = settings.showPois !== false;
  const tog = el('button', { className: 'act', type: 'button', textContent: show ? '地図から消す' : '地図に出す' });
  tog.onclick = () => { settings.showPois = !show; save('settings', settings); drawRoutePois(); renderPoiBox(); };
  const eki = P.items.filter((x) => x.k === 'eki').length, conv = P.items.filter((x) => x.k === 'conv').length;
  const rows = [el('div', { className: 'rp-line' },
    el('span', { textContent: `⛽ スタンド ${P.fuel}か所 ・ 道の駅 ${eki} ・ コンビニ ${conv}（地図の「給」「休」）` }), tog)];
  for (const r of P.rest) {
    const row = el('div', { className: 'th-row' }, el('span', { className: 'nm', textContent: `☕ 約${r.hour}時間後の休憩: ${r.n && r.n !== POI_KIND[r.k] ? `${r.n}（${POI_KIND[r.k]}）` : POI_KIND[r.k]}` }));
    row.onclick = () => { flyTo([r.lat, r.lon], 16); poiPopup(r); };
    rows.push(row);
  }
  rows.push(el('small', { className: 'park-note', textContent: '地図データ（OpenStreetMap）に登録されているものだけです。営業時間は現地で確かめてください' }));
  box.replaceChildren(...rows);
  box.hidden = false;
}
// シートの注意（スタンドがない区間・日の入り）
function poiWarnings() {
  const w = [];
  const P = current.pois;
  for (const g of P?.gaps || []) {
    const box = el('div', { className: 'warn' });
    const len = fmtDist(g.to - g.from);
    box.innerHTML = g.from < 500 ? `<b>⛽ 出発してから約${len}、ガソリンスタンドがありません</b>出発前に給油しておくと安心です`
      : g.to > P.total - 500 ? `<b>⛽ 最後の約${len}はガソリンスタンドがありません</b>出発から約${fmtDist(g.from)}の所のスタンドが最後です`
      : `<b>⛽ ガソリンスタンドがない区間 約${len}</b>出発から約${fmtDist(g.from)}〜${fmtDist(g.to)}の間。手前で給油しておくと安心です`;
    box.onclick = () => {
      const cum = [0]; for (let i = 1; i < current.shape.length; i++) cum.push(cum[i - 1] + haversine(current.shape[i - 1], current.shape[i]));
      fitRoute(current.shape.filter((p, i) => cum[i] >= g.from && cum[i] <= g.to));
    };
    w.push(box);
  }
  const sun = sunsetWarning();
  if (sun) w.push(sun);
  return w;
}

// ---- 日の入り ----
// 日の出・日の入りの時刻（よく知られた天文計算の式。誤差は 1〜2 分）
function sunTimes(date, lat, lon) {
  const rad = Math.PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545, e = rad * 23.4397, J0 = 0.0009;
  const d = date.valueOf() / dayMs - 0.5 + J1970 - J2000;
  const lw = rad * -lon, phi = rad * lat;
  const n = Math.round(d - J0 - lw / (2 * Math.PI));
  const ds = J0 + lw / (2 * Math.PI) + n;
  const M = rad * (357.5291 + 0.98560028 * ds);
  const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const transit = (a) => J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
  const noon = transit(ds);
  const cosw = (Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
  if (cosw < -1 || cosw > 1) return null; // 白夜・極夜（日本ではない）
  const set = transit(J0 + (Math.acos(cosw) + lw) / (2 * Math.PI) + n);
  const toDate = (j) => new Date((j + 0.5 - J1970) * dayMs);
  return { rise: toDate(noon - (set - noon)), set: toDate(set) };
}
const hhmm = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
// 今出発したときに、目的地に着くのが日の入りの後（またはぎりぎり）なら注意を出す。もう日が暮れているときは出さない
function sunsetWarning(now = new Date()) {
  const end = current.walk ? current.walk.shape.at(-1) : current.shape.at(-1);
  const sec = current.trip.summary.time + (current.walk?.trip.summary.time || 0);
  const eta = new Date(now.getTime() + sec * 1000);
  const sun = sunTimes(now, end[0], end[1]);
  if (!sun || now >= sun.set) return null;
  const left = (sun.set - eta) / 60000; // 着いてから日の入りまで（分）
  if (left > 30) return null;
  const box = el('div', { className: 'warn' + (left < 0 ? ' danger' : '') });
  box.innerHTML = left < 0
    ? `<b>🌇 着くのは日の入りの後です</b>今出発すると到着は ${hhmm(eta)}ごろ、日の入りは ${hhmm(sun.set)}。暗くなるので、ライトを点けて早めに休憩してください`
    : `<b>🌇 日の入りぎりぎりに着きます</b>今出発すると到着は ${hhmm(eta)}ごろ、日の入りは ${hhmm(sun.set)}`;
  return box;
}

// ===== 表示 =====
const ICONS = { 1: '●', 2: '●', 3: '●', 4: '🏁', 5: '🏁', 6: '🏁', 8: '↑', 9: '↗', 10: '→', 11: '↘', 12: '↶', 13: '↶', 14: '↙', 15: '←', 16: '↖', 17: '↑', 18: '↗', 19: '↖', 20: '↗', 21: '↖', 22: '↑', 23: '↗', 24: '↖', 25: '⤵', 26: '⟳', 27: '⟳', 28: '⛴', 29: '⛴' };

// ===== 原付 → 徒歩 =====
// 原付のルートの終点（原付を停める所）が目的地から離れているときは、そこから目的地までの歩きのルートを出す
const WALK_MIN = 40;          // これより近ければ歩きのルートは出さない（m）
const walkCache = new Map();
let walkPlan = null; // 🚶 で行く地点（planRoute が決める）。null なら「原付で入れない目的地だけ歩く」
async function walkRoute(route) {
  if (!places.to || route.gpxFixed) return null;
  const end = route.shape.at(-1);
  const stops = (walkPlan || [places.to]).map((x) => [x.lat, x.lon]);
  // 🚶 を選んでいないときは、原付の終点が目的地から離れているときだけ歩く
  if (!walkPlan && haversine(end, stops[0]) <= WALK_MIN) return null;
  const pts = [end, ...stops];
  const key = pts.map((q) => `${q[0].toFixed(5)},${q[1].toFixed(5)}`).join('>');
  if (!walkCache.has(key)) {
    walkCache.set(key, valhalla('/route', {
      locations: pts.map(([lat, lon]) => ({ lat, lon, type: 'break' })),
      costing: 'pedestrian', directions_options: { language: 'ja-JP', units: 'kilometers' },
    }).then((res) => Object.assign(prepareTrip(res.trip), { straight: false }))
      // 歩く道も見つからない（地図に道がない場所など）ときは直線で
      .catch(() => {
        const legs = pts.slice(1).map((q, i) => ({ shape: [pts[i], q], cum: [0, haversine(pts[i], q)], maneuvers: [] }));
        const len = legs.reduce((n, L) => n + L.cum[1], 0);
        return { straight: true, shape: pts, trip: { summary: { length: len / 1000, time: len / 1.2 } }, legs };
      }));
  }
  return walkCache.get(key);
}
// ===== 近くのバイク駐車場 =====
// OpenStreetMap の「バイク駐車場」「バイクも停められる駐車場」「原付も停められる駐輪場」を、目的地のまわりから探す
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const parkCache = new Map();          // 探している途中のものも入る（同じ場所を二重に問い合わせない）
const parkStore = load('parkCache', {}); // 取れた結果は端末に 1 週間覚えておく
const PARK_TTL = 7 * 24 * 3600 * 1000;
var parkMarkers = []; // var: 起動直後に setPlace から呼ばれても使えるように
// 2km 四方を 1 回で取って、距離で絞る（around を何回も投げるより速い）
async function findParking(dest, radius = 2000, onWait = null) {
  const key = `v5:${dest[0].toFixed(4)},${dest[1].toFixed(4)},${radius}`; // v5: 学校・高速の SA/PA の中をアプリ側で判定するようにした
  for (const k of Object.keys(parkStore)) if (!k.startsWith('v5:')) delete parkStore[k];
  if (parkStore[key] && Date.now() - parkStore[key].t < PARK_TTL) return parkStore[key].list;
  if (parkCache.has(key)) return parkCache.get(key);
  const p = fetchParking(dest, radius, onWait).then((list) => {
    if (list) {
      parkStore[key] = { t: Date.now(), list };
      // 古いものから消して、覚えておくのは 50 か所まで
      const keys = Object.keys(parkStore).sort((a, b) => parkStore[a].t - parkStore[b].t);
      for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete parkStore[k];
      save('parkCache', parkStore);
    }
    parkCache.delete(key);
    return list;
  });
  parkCache.set(key, p);
  return p;
}
// 点が多角形（[{lat, lon}, …]）の中にあるか（レイキャスティング）
function pointInRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > lat) !== (b.lat > lat) && lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}
// 関係者しか使えない駐車場（学校・会社・マンションなど）
const SCHOOL_NAME_RE = /(大学|高校|高等学校|中学|小学|学校|学園|学院|キャンパス|幼稚園|保育園|こども園|附属)/;
// 高速道路の休憩施設（名前で分かるもの）
const HIGHWAY_NAME_RE = /(サービスエリア|パーキングエリア|ハイウェイオアシス|[^A-Za-z](SA|PA)(\s|\(|（|$))/;
function staffOnly(t) {
  if (/^(private|no|permit|students|staff|employees|residents)$/.test(t.access || '')) return true;
  if (/^(private|no|students|staff|employees|residents)$/.test(t['motorcycle:access'] || t['access:motorcycle'] || '')) return true;
  return SCHOOL_NAME_RE.test(`${t.name || ''} ${t.operator || ''}`) || HIGHWAY_NAME_RE.test(t.name || '');
}
async function fetchParking(dest, radius, onWait) {
  const [la, lo] = dest;
  const dLat = radius / 111000, dLon = radius / (111000 * Math.cos(la * Math.PI / 180));
  const bb = `${la - dLat},${lo - dLon},${la + dLat},${lo + dLon}`;
  const q = `[out:json][timeout:60][bbox:${bb}];(`
    + `nwr[amenity=motorcycle_parking];`
    + `nwr[amenity=parking][motorcycle~"^(yes|designated)$"];`
    + `nwr[amenity=bicycle_parking][~"^(moped|motorcycle)$"~"^(yes|designated)$"];`
    + `)->.p;.p out center tags;`
    // 学校・大学・幼稚園の敷地と、高速道路のサービスエリア・パーキングエリアの「形」ももらう。
    // その中にある駐車場（関係者用・原付は高速に入れない）はアプリ側で外す。
    // （サーバー側で「中にあるか」を判定させる map_to_area は、サーバーの台によって効いたり効かなかったりした）
    // 「道の駅」も同じ休憩施設として登録されていることがあるので、休憩施設は高速道路に接しているものだけ
    + `(way[amenity~"^(school|university|college|kindergarten)$"];rel[amenity~"^(school|university|college|kindergarten)$"];)->.s;.s out geom;`
    // 高速道路の線と、休憩施設の形。「高速道路に接しているか」もアプリ側で判定する（サーバーの around は台によって結果が違った）
    + `(way[highway~"^(motorway|motorway_link)$"];way[motorroad=yes];)->.m;.m out geom;`
    + `(way[highway~"^(services|rest_area)$"];rel[highway~"^(services|rest_area)$"];)->.x;.x out geom;`;
  const elements = await overpassQuery(q, onWait);
  if (!elements) return null; // サーバーにつながらなかった（「見つからない」とは別）
  return parkingFromElements(elements, dest, radius);
}
// Overpass に頼んで elements を返す。つながらない・時間切れなら null
// メインのサーバーは混むと何を聞いても 30〜40 秒かかるが、待てば返ってくる（なので 60 秒まで待つ）。
// 混みすぎだとすぐ「受け付けられない」（502/429）と断ってくるので、そのときは少し間をあけてメインに頼み直す。
// 予備のサーバーはエラーを返すか黙ったままのことが多いので、最後に 15 秒だけ試す
async function overpassQuery(q, onWait = null) {
  const tries = [
    { url: OVERPASS[0], wait: 0, limit: 60000 },
    { url: OVERPASS[0], wait: 3000, limit: 60000 },
    { url: OVERPASS[0], wait: 6000, limit: 60000 },
    ...OVERPASS.slice(1).map((url) => ({ url, wait: 0, limit: 15000 })),
  ];
  let elements = null;
  let t0 = 0;
  for (const [i, t] of tries.entries()) {
    if (t.wait) { onWait?.(i); await new Promise((r) => setTimeout(r, t.wait)); }
    t0 = performance.now();
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), t.limit);
      const r = await fetch(t.url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ac.signal })
        .finally(() => clearTimeout(timer));
      if (r.ok) {
        const j = await r.json();
        // サーバーが時間切れになると、エラーではなく「途中までの結果」＋ remark（時間切れのメモ）で返してくる。
        // そのまま使うと学校や SA/PA の敷地が抜けて、外すはずの駐車場が出てしまうので、やり直す
        if (!j.remark || !/error|timed out|timeout/i.test(j.remark)) { elements = j.elements; break; }
      }
      // 断られた（混みすぎ）なら次の「間をあけて頼み直す」へ。それ以外のエラーでも次へ
    } catch { /* 時間切れ・つながらない: 次へ */ }
    // メインが時間切れ（返事なし）だったら、メインに頼み直しても同じなので予備へ進む
    if (!elements && t.url === OVERPASS[0] && i < 2 && performance.now() - t0 > t.limit - 1000) {
      tries.splice(i + 1, 2 - i);
    }
  }
  return elements;
}
function parkingFromElements(elements, dest, radius) {
  // 学校・高速の休憩施設の敷地（形つきで返ってきたもの）。リレーションは外側の線をつないだもの
  const rings = (e) => e.geometry ? [e.geometry] : (e.members || []).filter((m) => m.role !== 'inner' && m.geometry).map((m) => m.geometry);
  const motorPts = elements.filter((e) => e.geometry && (/^(motorway|motorway_link)$/.test(e.tags?.highway) || e.tags?.motorroad === 'yes')).flatMap((e) => e.geometry);
  // 休憩施設は、高速道路から 80m 以内に角があるものだけ（道の駅など一般道のものは外さない）
  const nearMotorway = (rs) => rs.some((g) => g.some((v) => motorPts.some((m) => Math.abs(m.lat - v.lat) < 0.001 && haversine([m.lat, m.lon], [v.lat, v.lon]) < 80)));
  const areas = elements.filter((e) => e.tags && (e.geometry || e.members)).flatMap((e) => {
    if (/^(school|university|college|kindergarten)$/.test(e.tags.amenity)) return rings(e);
    if (/^(services|rest_area)$/.test(e.tags.highway) && nearMotorway(rings(e))) return rings(e);
    return [];
  });
  const inAnyArea = (lat, lon) => areas.some((g) => pointInRing(lat, lon, g));
  const kindOf = (t) => t.amenity === 'motorcycle_parking' ? 'バイク駐車場' : t.amenity === 'parking' ? '駐車場（バイク可）' : '駐輪場（原付可）';
  const isParking = (t) => /^(motorcycle_parking|parking|bicycle_parking)$/.test(t.amenity);
  const list = elements.filter((e) => e.tags && isParking(e.tags) && !e.geometry && !staffOnly(e.tags)).map((e) => {
    const t = e.tags;
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (lat == null || inAnyArea(lat, lon)) return null;
    const fee = t.fee === 'no' ? '無料' : t.fee === 'yes' ? '有料' : '';
    const cap = t['capacity:motorcycle'] || t.capacity;
    const forCustomers = t.access === 'customers' ? 'お客さん用' : '';
    return { name: t.name || kindOf(t), kind: kindOf(t), lat, lon, fee: [fee, forCustomers].filter(Boolean).join('・'), cap: cap ? `${cap}台` : '', dist: haversine([lat, lon], dest) };
  }).filter((x) => x && x.dist <= radius).sort((a, b) => a.dist - b.dist);
  // 同じ場所に重なっているもの（点と区画の両方が登録されているなど）は 1 つに
  const out = [];
  for (const x of list) if (!out.some((o) => haversine([o.lat, o.lon], [x.lat, x.lon]) < 25)) out.push(x);
  return out.slice(0, 8);
}
function clearParkMarkers() { parkMarkers.forEach((m) => m.remove()); parkMarkers = []; }
$('#btn-parking').onclick = () => showParking();
// 駐車場を決める（null でやめる）
function setPark(park, replan = true) {
  places.park = park ? { name: park.name, lat: park.lat, lon: park.lon } : null;
  clearParkMarkers();
  if (replan && places.to) planRoute();
}
// ストリートビューで駐車場の様子を見るボタン（停めていい場所か、入口はどこかを確かめる）
function svButton(x) {
  const a = el('a', { className: 'act sv-btn', href: streetViewUrl(x.lat, x.lon, null), target: '_blank', rel: 'noopener', textContent: '📷 見る' });
  a.title = 'ストリートビューで見る';
  return a;
}
// 速い代わりに、名前の付いた駐車場しか出ない（Photon）。Overpass の返事を待つ間に先に出す
async function quickParking(dest) {
  try {
    const j = await fetch(`https://photon.komoot.io/reverse?lat=${dest[0]}&lon=${dest[1]}&radius=2&limit=20&osm_tag=amenity:motorcycle_parking&lang=default`).then((r) => r.json());
    return j.features.map((f) => {
      const [lon, lat] = f.geometry.coordinates;
      return { name: f.properties.name || 'バイク駐車場', kind: 'バイク駐車場', lat, lon, fee: '', cap: '', dist: haversine([lat, lon], dest) };
    }).filter((x) => x.dist <= 2000 && !SCHOOL_NAME_RE.test(x.name) && !HIGHWAY_NAME_RE.test(x.name)).sort((a, b) => a.dist - b.dist).slice(0, 8);
  } catch { return []; }
}
async function showParking() {
  if (!places.to) return;
  const box = $('#parking');
  const status = (t) => box.replaceChildren(el('div', { className: 'park-status', textContent: t }));
  box.hidden = false;
  status('近くのバイク駐車場を探しています…');
  const dest = [places.to.lat, places.to.lon];
  let done = false;
  const quick = quickParking(dest);
  quick.then((l) => { if (!done && l.length) renderParking(l, '名前のある駐車場だけ先に出しています（全部は地図データのサーバーの返事が来てから）'); });
  const slow = setTimeout(() => { if (!box.querySelector('.park-row')) status('地図データのサーバーが遅いので、30 秒くらいかかることがあります…'); }, 4000);
  const full = await findParking(dest, 2000, () => { if (!box.querySelector('.park-row')) status('地図データのサーバーが混んでいるので、もう一度試しています…'); });
  done = true;
  clearTimeout(slow);
  if (full) return renderParking(full);
  const l = await quick;
  if (l.length) return renderParking(l, '地図データのサーバーが混んでいて全部は取れませんでした。名前のある駐車場だけです');
  status('駐車場のデータを取れませんでした（サーバーが混んでいるかも）。少ししてからもう一度押してください');
}
// 800m 以内にあればそれだけ、なければ 2km 以内を出す
function renderParking(all, note = '') {
  const box = $('#parking');
  if (box.hidden) return;
  clearParkMarkers();
  const near = all.filter((x) => x.dist <= 800);
  const wider = !near.length;
  const list = wider ? all : near;
  if (!list.length) {
    box.replaceChildren(el('div', { className: 'park-status', textContent: '目的地から 2km 以内に、地図に登録されたバイク駐車場は見つかりませんでした' }));
    return;
  }
  const rows = list.map((x, i) => {
    const b = el('button', { className: 'act', textContent: 'ここに停める' });
    b.onclick = () => { box.hidden = true; setPark(x); };
    const row = el('div', { className: 'park-row' },
      el('span', { className: 'park-no', textContent: String(i + 1) }),
      el('div', { className: 'park-info' }, el('b', { textContent: x.name }),
        el('small', { textContent: [x.kind !== x.name ? x.kind : '', `目的地まで約${fmtDist(x.dist)}（歩いて${fmtTime(x.dist * 1.3 / 1.2)}くらい）`, x.fee, x.cap].filter(Boolean).join('・') })),
      el('div', { className: 'park-acts' }, svButton(x), b));
    row.onclick = (e) => { if (!e.target.closest('button, a')) flyTo([x.lat, x.lon], 17); };
    const m = htmlMarker(`<div class="park-cand">${i + 1}</div>`, [x.lat, x.lon]);
    // 地図の番号を押したら、いきなり決めずに、ストリートビューで様子を見てから選べるように
    m.getElement().onclick = (e) => {
      e.stopPropagation();
      const go = el('button', { className: 'act', textContent: 'ここに停める' });
      go.onclick = () => { popup?.remove(); box.hidden = true; setPark(x); };
      openPopup([x.lon, x.lat], el('div', { className: 'menu' },
        el('b', { textContent: `${i + 1}. ${x.name}` }),
        el('small', { textContent: [x.kind !== x.name ? x.kind : '', `目的地まで約${fmtDist(x.dist)}`, x.fee, x.cap].filter(Boolean).join('・') }),
        svButton(x), go));
    };
    parkMarkers.push(m);
    return row;
  });
  const close = el('button', { className: 'act', textContent: '閉じる' });
  close.onclick = () => { box.hidden = true; clearParkMarkers(); };
  box.replaceChildren(el('div', { className: 'park-head' }, el('b', { textContent: wider ? '🅿 近くのバイク駐車場（800m 以内になかったので 2km まで）' : '🅿 近くのバイク駐車場' }), close),
    ...(note ? [el('small', { className: 'park-note', textContent: note })] : []), ...rows,
    el('small', { className: 'park-note', textContent: '地図データ（OpenStreetMap）に登録されているものだけです。料金・台数・原付が停められるかは現地で確認してください' }));
  fitRoute([[places.to.lat, places.to.lon], ...list.map((x) => [x.lat, x.lon])]);
}

// 原付の最後の案内を「ここで原付を停めます」に
function markParking(route) {
  const last = route.legs.at(-1).maneuvers.at(-1);
  if (!last || last.parked) return;
  Object.assign(last, {
    parked: true, instruction: 'ここで原付を停めます', verbal_pre_transition_instruction: 'ここで原付を停めて、歩きます',
    verbal_transition_alert_instruction: '原付を停める場所です',
  });
}
let parkMarker = null;
function drawWalk() {
  setOverlay('walk', fc(current?.walk ? [lineFeature(current.walk.shape)] : []));
  // 原付を停める場所に 🅿
  parkMarker?.remove(); parkMarker = null;
  if (current?.walk) {
    parkMarker = htmlMarker('<div class="park-pin" title="ここで原付を停めます">🅿</div>', current.shape.at(-1));
    parkMarker.getElement().onclick = (e) => { e.stopPropagation(); openPopup(ll(current.shape.at(-1)), `🅿 ここで原付を停めて、歩いて約${fmtTime(current.walk.trip.summary.time)}（${fmtDist(current.walk.trip.summary.length * 1000)}）<br>${svLink(current.shape.at(-1)[0], current.shape.at(-1)[1], null)}`); };
  }
}

let badgeMarkers = [];
function selectRoute(i, fit = true) {
  current = candidates[i];
  setOverlay('alts', fc(candidates.map((c, j) => j === i ? null : lineFeature(c.shape, { idx: j })).filter(Boolean)));
  setOverlay('route', fc([lineFeature(current.shape)]));
  badgeMarkers.forEach((m) => m.remove());
  badgeMarkers = current.twoStage.map((t) => {
    const m = htmlMarker('<div class="turn-badge">二段階</div>', t.latlng, { anchor: 'bottom', offset: [0, -4] });
    m.getElement().onclick = (e) => {
      e.stopPropagation();
      openPopup(ll(t.latlng), `二段階右折の可能性<br>${esc(t.road)}（片側${t.lanes}車線）<br><small>信号のある交差点なら二段階右折。標識を確認してください。</small><br>${svLink(t.view.lat, t.view.lon, t.view.heading, '📷 交差点をストリートビューで見る')}`);
    };
    return m;
  });
  drawWalk();
  if (!current.pois && !current.poisFailed) current.poisLoading = true;
  renderSheet(i);
  schedulePois(current);
  if (fit) fitRoute(current.walk ? [...current.shape, ...current.walk.shape] : [...current.shape, ...(places.to ? [[places.to.lat, places.to.lon]] : [])]);
  // 歩きのルートは後から（出たら地図と案内を描き直す）
  const route = current;
  if (route.walk === undefined) {
    walkRoute(route).then((w) => {
      route.walk = w;
      if (w) markParking(route);
      // 歩く部分があるときは、駐車場を裏で先に探しておく（押したときにすぐ出るように）
      if (w && places.to && !places.park) findParking([places.to.lat, places.to.lon]).catch(() => {});
      if (current !== route) return;
      drawWalk();
      renderSheet(candidates.indexOf(route));
    });
  }
  for (const L of current.legs) for (const m of L.maneuvers) for (const n of m.street_names || []) requestAlias(n, L.shape[m.begin_shape_index]);
}
map.on('click', 'alts', (e) => selectRoute(e.features[0].properties.idx, false));
map.on('mouseenter', 'alts', () => (map.getCanvas().style.cursor = 'pointer'));
map.on('mouseleave', 'alts', () => (map.getCanvas().style.cursor = ''));

function renderSheet(sel) {
  const s = current.trip.summary;
  $('#alts').replaceChildren(...(candidates.length > 1 ? candidates.map((c, j) => {
    const big = c.bigKm ? c.bigKm.main + c.bigKm.sub : null;
    const b = el('button', { className: j === sel ? 'sel' : '', textContent: `ルート${j + 1}  ${fmtTime(c.trip.summary.time)}・曲がる${c.turns}回${settings.vehicle === '1' ? `・二段階${c.analyzed ? c.twoStage.length : '?'}` : ''}${big != null && c.analyzed ? `・大通り${big.toFixed(1)}km` : ''}` });
    b.onclick = () => selectRoute(j, false);
    return b;
  }) : []));
  // ルートの終点が目的地から離れている = 原付で入れない場所。残りは歩き
  const end = current.shape.at(-1);
  const walk = places.to ? haversine(end, [places.to.lat, places.to.lon]) : 0;
  const startWalk = places.from?.publicOnly ? haversine(current.shape[0], [places.from.lat, places.from.lon]) : 0;
  const W = current.walk;
  // 自分で 🚶 を選んだときは理由を出さない（自動で歩きにしたときだけ）
  const reason = !walkPlan && WALK_REASON[places.to?.walkReason] ? `<br><small>${WALK_REASON[places.to.walkReason]}</small>` : '';
  $('#summary').innerHTML = (W
    ? `${fmtTime(s.time + W.trip.summary.time)}<small>原付 ${fmtTime(s.time)}（${fmtDist(s.length * 1000)}）＋ 徒歩 ${fmtTime(W.trip.summary.time)}</small>`
    : `${fmtTime(s.time)}<small>${fmtDist(s.length * 1000)} ・ 曲がる${current.turns}回${settings.vehicle === '1' && current.analyzed ? ` ・ 二段階${current.twoStage.length}` : ''}${current.analyzed && current.bigKm ? ` ・ 大通り${(current.bigKm.main + current.bigKm.sub).toFixed(1)}km` : ''} ・ ${settings.speed}km/h想定</small>`)
    + (places.park ? `<div class="walk">🅿 ${esc(places.park.name)}に停める <a class="act sv-btn" href="${streetViewUrl(places.park.lat, places.park.lon, null)}" target="_blank" rel="noopener">📷 見る</a> <button class="act" id="btn-park-off" type="button">やめる</button></div>` : '')
    + (W ? `<div class="walk">🚶 原付を停めて、歩いて約${fmtTime(W.trip.summary.time)}（${fmtDist(W.trip.summary.length * 1000)}${W.straight ? '・歩く道が地図にないので直線' : ''}）${places.park ? '' : reason}</div>`
      : walk > WALK_MIN ? `<div class="walk">🚶 原付を停めて目的地まで徒歩 約${fmtDist(walk)}（直線・歩きのルートを検索中…）${reason}</div>` : '')
    + (startWalk > 40 ? `<div class="walk">🚶 出発地から原付で走り出せる道まで 約${fmtDist(startWalk)}（直線）</div>` : '');

  $('#btn-park-off')?.addEventListener('click', () => setPark(null));
  renderThroughBox();
  renderPoiBox();
  const w = [];
  if (current.twoStage.length) {
    const box = el('div', { className: 'warn' });
    box.innerHTML = `<b>二段階右折の可能性 ${current.twoStage.length}か所</b>3車線以上の道路からの右折（地図の「二段階」）`;
    box.onclick = () => fitRoute(current.twoStage.map((t) => t.latlng));
    w.push(box);
  }
  w.push(...poiWarnings());
  $('#warnings').replaceChildren(...w);

  const steps = [];
  current.legs.forEach((L) => L.maneuvers.forEach((m) => {
    const li = el('li', {});
    const two = m.flags.includes('two-stage');
    const v = approachView(L.shape, m.begin_shape_index);
    li.innerHTML = `<span class="ico">${m.parked ? '🅿' : ICONS[m.type] || '•'}</span><span class="txt">${esc(m.instruction)}${two ? '<span class="tag">二段階右折?</span>' : ''}<br><span class="d">${m.length ? fmtDist(m.length * 1000) : ''}</span></span>${svLink(v.lat, v.lon, v.heading, '📷')}`;
    li.querySelector('.sv').onclick = (e) => e.stopPropagation();
    li.onclick = () => flyTo(L.shape[m.begin_shape_index], 17);
    steps.push(li);
  }));
  if (W) {
    steps.push(el('li', { className: 'step-sep', textContent: `🚶 ここから徒歩（${fmtDist(W.trip.summary.length * 1000)}）` }));
    W.legs.forEach((WL, wi) => {
      if (!WL.maneuvers.length) steps.push(el('li', { className: 'walkstep', innerHTML: `<span class="ico">🚶</span><span class="txt">${wi < W.legs.length - 1 ? '経由地' : '目的地'}まで歩きます（直線）</span>` }));
      WL.maneuvers.forEach((m) => {
        const li = el('li', { className: 'walkstep' });
        li.innerHTML = `<span class="ico">${ICONS[m.type] || '•'}</span><span class="txt">${esc(m.instruction)}<br><span class="d">${m.length ? fmtDist(m.length * 1000) : ''}</span></span>`;
        li.onclick = () => flyTo(WL.shape[m.begin_shape_index], 18);
        steps.push(li);
      });
    });
  }
  $('#steps').replaceChildren(...steps);

  $('#sheet').hidden = false;
  document.body.classList.add('has-route');
  requestAnimationFrame(() => document.body.style.setProperty('--sheet-h', $('#sheet').offsetHeight + 'px'));
}
$('#btn-steps').onclick = () => {
  const s = $('#steps'); s.hidden = !s.hidden;
  $('#btn-steps').textContent = s.hidden ? '道順' : '閉じる';
  document.body.style.setProperty('--sheet-h', $('#sheet').offsetHeight + 'px');
};

// ===== ナビ =====
const nav = { on: false, legIdx: 0, mIdx: 0, lastIdx: 0, offCount: 0, spoken: new Set(), wake: null, rerouting: false, retryAt: 0, fails: 0, paused: '', prevPt: null };

// ===== 音声（ずんだもん / 端末の声） =====
// 決まり文句は VOICEVOX で作ったずんだもんの音声（web/voice/zundamon/、tools/make_voice.py で作る）をつないで流す。
// 音声ファイルがない文・道路名が入る文は端末の読み上げ（speechSynthesis）で読む
const zunda = { ctx: null, index: null, buf: {}, queue: Promise.resolve(), sources: [] };
// 声を足したとき古い一覧が残らないように、毎回新しいか確かめる（no-cache）
fetch('voice/zundamon/index.json', { cache: 'no-cache' }).then((r) => r.ok ? r.json() : null).then((j) => (zunda.index = j)).catch(() => {});
// iPhone（Safari 16.4 以降）の音の扱い。'playback' は他のアプリの音楽を止めてしまうので使わない。
// ふだんは 'ambient'（他の音と重ねる）、しゃべる間だけ 'transient'（他のアプリの音を小さくする）にして、終わったら戻す
const setAudioSession = (type) => { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} };
let duckTimer = null;
function duckOthers() { clearTimeout(duckTimer); setAudioSession('transient'); }
function unduckOthers() { clearTimeout(duckTimer); duckTimer = setTimeout(() => setAudioSession('ambient'), 400); }
// Android の Chrome は、<audio> で 5 秒より短い音を鳴らすときだけ「少しの間ほかのアプリの音を小さくして」と OS に頼む。
// Web Audio はこの対象外で、音楽に重なってしまう。なので Android では <audio> で 1 つずつ流す
const isAndroid = /Android/i.test(navigator.userAgent);
function playClip(file) {
  return new Promise((res) => {
    const a = zunda.el;
    a.onended = a.onerror = () => res();
    a.src = 'voice/zundamon/' + file;
    a.play().catch(() => res());
  });
}
// ナビ開始のタップの中で呼ぶ（スマホはユーザー操作がないと音を出せない）
function unlockVoice() {
  setAudioSession('ambient');
  if (settings.voiceType !== 'zundamon' || !zunda.index) return;
  if (isAndroid && !zunda.el) {
    // タップの中で一度鳴らして（音は消して）おくと、あとから声を流せる
    zunda.el = new Audio();
    const first = Object.values(zunda.index)[0];
    if (first) { zunda.el.muted = true; zunda.el.src = 'voice/zundamon/' + first.file; zunda.el.play().then(() => { zunda.el.pause(); zunda.el.muted = false; }).catch(() => { zunda.el.muted = false; }); }
  }
  zunda.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  zunda.ctx.resume?.();
  for (const [id, v] of Object.entries(zunda.index)) {
    zunda.buf[id] ??= fetch('voice/zundamon/' + v.file).then((r) => r.arrayBuffer())
      .then((a) => new Promise((res, rej) => zunda.ctx.decodeAudioData(a, res, rej))).catch(() => { delete zunda.buf[id]; return null; });
  }
}
const canZunda = (ids) => settings.voiceType === 'zundamon' && ids?.length && (zunda.el
  ? ids.every((id) => id && zunda.index?.[id]) // Android: ファイルがあればよい
  : zunda.ctx && ids.every((id) => id && zunda.buf[id]));
// ids: ずんだもんの音声の並び、text: 音声がないとき端末の声で読む文
function speak(text, ids) {
  if (!settings.voice || !text) return;
  if (canZunda(ids)) {
    zunda.queue = zunda.queue.then(async () => {
      duckOthers();
      if (zunda.el) {
        for (const id of ids) { if (!settings.voice) break; await playClip(zunda.index[id].file); }
        unduckOthers();
        return;
      }
      for (const id of ids) {
        const b = await zunda.buf[id];
        if (!b || !settings.voice) break;
        await new Promise((res) => {
          const src = zunda.ctx.createBufferSource();
          src.buffer = b; src.connect(zunda.ctx.destination);
          src.onended = () => { zunda.sources = zunda.sources.filter((x) => x !== src); res(); };
          zunda.sources.push(src); src.start();
        });
      }
      unduckOthers();
    });
    return;
  }
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = 'ja-JP'; u.rate = 1.05;
  u.onstart = duckOthers;
  u.onend = u.onerror = unduckOthers;
  speechSynthesis.speak(u);
}
function stopVoice() {
  speechSynthesis?.cancel();
  unduckOthers();
  if (zunda.el) { zunda.el.pause(); zunda.el.onended?.(); }
  zunda.sources.forEach((s) => { try { s.stop(); } catch {} });
  zunda.sources = [];
}
// 曲がり角の種類 → ずんだもんの音声（Valhalla の maneuver type）
const zTurn = (type) => { const id = 't' + (type === 13 ? 12 : type); return zunda.index?.[id] ? id : null; };

$('#btn-nav').onclick = async () => {
  if (!current) return;
  if (!me) return toast('現在地が取れていません');
  unlockVoice(); // タップの直後（await より前）でないと、スマホは音を出させてくれない
  // 出発地を入力したときはそのルートのまま。今いる場所がルートから離れていれば、ルートに乗るまで案内を待つ
  const startPt = current.legs[0].shape[0];
  const waitJoin = !!places.from && haversine([me.lat, me.lon], startPt) > 60;
  Object.assign(nav, { on: true, legIdx: 0, mIdx: 0, lastIdx: 0, offCount: 0, spoken: new Set(), waitJoin, retryAt: 0, fails: 0, paused: '', prevPt: null, walking: false, offLocked: false, offSpoken: false, gapSaid: new Set(), back: null, backBusy: false, backRetryAt: 0, lastOnIdx: 0 });
  endBackRoute();
  $('#btn-unlock').hidden = !routeLock || !!current?.gpxFixed; // GPX の道順そのままのときは固定をやめられない
  document.body.classList.remove('walking');
  document.body.classList.add('navigating');
  $('#nav-top').hidden = $('#nav-bottom').hidden = false;
  try { nav.wake = await navigator.wakeLock?.request('screen'); } catch {}
  meMarker?.getElement().classList.add('nav');
  const first = current.legs[0].maneuvers[0];
  if (waitJoin) speak(`出発地点の${places.from.name}まで向かってください`, ['toStart']);
  else speak(first.verbal_pre_transition_instruction || first.instruction, ['start']);
  navUpdate(me);
};
$('#btn-nav-end').onclick = () => endNav();
$('#btn-mute').onclick = () => { settings.voice = !settings.voice; save('settings', settings); $('#btn-mute').textContent = settings.voice ? '🔊' : '🔇'; if (!settings.voice) stopVoice(); };
document.addEventListener('visibilitychange', async () => {
  if (nav.on && document.visibilityState === 'visible') { try { nav.wake = await navigator.wakeLock?.request('screen'); } catch {} }
});

// keepVoice: 到着のときは「到着しました」を最後まで読ませる
function endNav(keepVoice = false) {
  nav.on = false;
  document.body.classList.remove('navigating', 'walking');
  setPoiVisible(false);
  nav.walking = false;
  nav.offLocked = false;
  endBackRoute();
  $('#nav-arrow').style.transform = '';
  $('#nav-top').hidden = $('#nav-bottom').hidden = true;
  $('#btn-unlock').hidden = true;
  nav.wake?.release?.(); nav.wake = null;
  if (!keepVoice) stopVoice();
  meMarker?.getElement().classList.remove('nav');
  meMarker?.setRotation(0);
  map.easeTo({ bearing: 0, pitch: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 600 });
}

onPosition.push((p) => { if (nav.on) navUpdate(p); });

function navUpdate(p) {
  const kmh = p.speed != null && p.speed >= 0 ? Math.round(p.speed * 3.6) : null;
  $('#nav-speed b').textContent = kmh ?? '–';
  $('#nav-speed').classList.toggle('over', settings.vehicle === '1' && kmh != null && kmh > 30);

  // 歩きに切り替えた後は、歩きのルートを案内する
  const L = nav.walking ? current.walk.legs[nav.wLeg] : current.legs[nav.legIdx];
  const pt = [p.lat, p.lon];
  const near = navNearest(pt, L);
  if (nav.waitJoin) {
    // 入力した出発地のルートに乗るまでは再検索せず、出発地点までの距離だけ出す
    if (near.d > 40 || (p.acc ?? 0) > 60) {
      const toStart = haversine(pt, L.shape[0]);
      $('#nav-arrow').textContent = '⚑';
      $('#nav-dist').textContent = fmtDist(toStart);
      $('#nav-text').textContent = `出発地点（${places.from?.name || 'ルートの始まり'}）まで向かってください`;
      $('#nav-warn').textContent = p.acc > ROUGH_ACC ? `現在地の誤差 約${fmtDist(p.acc)}` : '';
      $('#nav-remain').innerHTML = `<b>${fmtDist(L.cum.at(-1))}</b><br><small>ルートに乗ったら案内を始めます</small>`;
      return;
    }
    nav.waitJoin = false;
    nav.lastIdx = near.i;
    speak('ルートに乗りました。案内を始めます', ['joined']);
  }
  // 走っている向き: GPS の向き（ある程度速いとき）か、15m 以上動いた前の位置からの向き
  if (!nav.prevPt || haversine(nav.prevPt, pt) > 15) {
    if (nav.prevPt) nav.heading = (bearing(nav.prevPt, pt) + 360) % 360;
    nav.prevPt = pt;
  }
  if (p.heading != null && !isNaN(p.heading) && (p.speed ?? 0) > 2) nav.heading = p.heading;
  // ルートの上で一番先まで進んだ所（戻らない。外れて走った道が、前に通った所の近くを通っても下がらないように）
  if (!nav.walking && near.d <= 50 && (!nav.offLocked || near.d < 35)) nav.lastOnIdx = Math.max(nav.lastOnIdx || 0, near.i);
  // GPX の道順に戻る道を案内している間は、そちらを出す（元の道順に戻ったら false が返って、ふつうの案内を続ける）
  if (nav.back && !nav.walking && navBackUpdate(p, pt, L, near)) return;
  // 歩いているときは再検索しない（歩きは道を外れても困らないので、目的地までの距離を出し続ける）
  if (nav.walking) { nav.offCount = 0; nav.paused = near.d > 50 ? '🚶 ルートから離れています' : ''; }
  else if (near.d > 50 && (p.acc ?? 0) < 60) {
    // ルート固定中は検索し直さない。ルートに戻る向きを案内する（下の offLocked）
    if (routeLock) {
      if (++nav.offCount >= 2) nav.offLocked = true;
      // GPX の道順そのままのルートなら、今いる所から道順に戻るまでの道を探して案内する（探している間・見つからないときは矢印だけ）
      if (nav.offLocked && current.gpxFixed && !nav.back && !nav.backBusy && navigator.onLine && Date.now() >= nav.backRetryAt) requestBackRoute(p, L, near);
    }
    // 電波がないときは再検索しない（元のルートのまま案内を続け、電波が戻ったら再開）
    else if (!navigator.onLine) nav.paused = '📵 電波がないので再検索を止めています。元のルートで案内中';
    else if (++nav.offCount >= 3 && !nav.rerouting && Date.now() >= nav.retryAt) reroute(p);
  } else if (!nav.offLocked || near.d < 35) {
    if (nav.offLocked) { nav.offLocked = false; speak('ルートに戻りました', ['backOnRoute']); }
    nav.offCount = 0; nav.paused = '';
  }
  if (!routeLock) nav.offLocked = false;
  nav.lastIdx = near.i;
  const along = L.cum[near.i] + near.t * (L.cum[near.i + 1] - L.cum[near.i] || 0);

  // 次のマニューバ（歩きのルートが直線のときは案内がないので「目的地まで」）
  while (nav.mIdx < L.maneuvers.length - 1 && L.maneuvers[nav.mIdx + 1].begin_shape_index <= near.i) nav.mIdx++;
  const next = L.maneuvers[Math.min(nav.mIdx + 1, L.maneuvers.length - 1)]
    || { type: 4, instruction: '目的地まで歩きます', begin_shape_index: L.shape.length - 1, flags: [] };
  const dNext = Math.max(0, L.cum[next.begin_shape_index] - along);

  $('#nav-arrow').textContent = next.parked ? '🅿' : ICONS[next.type] || '↑';
  $('#nav-dist').textContent = fmtDist(dNext);
  $('#nav-text').textContent = (nav.walking ? '🚶 ' : '') + next.instruction;
  const two = next.flags?.includes('two-stage') ? '⚠ 二段階右折の可能性' : '';
  // この先に長くスタンドがない区間があれば、2km 手前から知らせる（声は 1 回だけ。再検索しても同じ区間はくり返さない）
  let fuelAhead = '';
  if (current.pois && !nav.walking) {
    let pos = along;
    for (let k = 0; k < nav.legIdx; k++) pos += current.legs[k].cum.at(-1);
    const g = current.pois.gaps.find((x) => x.from > 500 && x.from - pos > -200 && x.from - pos < 2000);
    if (g) {
      fuelAhead = `⛽ この先 約${fmtDist(g.to - g.from)} スタンドなし`;
      const key = Math.round((g.to - g.from) / 3000);
      if (!nav.gapSaid.has(key)) { nav.gapSaid.add(key); speak(`この先、約${Math.round((g.to - g.from) / 1000)}キロ、ガソリンスタンドがありません`, ['fuelGap']); }
    }
  }
  // 日の入りまで 30 分を切ったら出す
  const sun = sunTimes(new Date(), pt[0], pt[1]);
  const toSunset = sun ? (sun.set - Date.now()) / 60000 : -1;
  const sunWarn = toSunset > 0 && toSunset <= 30 ? `🌇 日の入りまで あと${Math.ceil(toSunset)}分` : '';
  $('#nav-warn').textContent = [nav.paused, two, fuelAhead, sunWarn].filter(Boolean).join(' / ');

  const key = `${nav.walking ? 'w' + nav.wLeg : nav.legIdx}-${nav.mIdx + 1}`;
  // ルートから外れている間は曲がる案内をしない（戻る向きだけ）
  if (nav.offLocked) { /* 下で案内 */ }
  else if (dNext < 300 && dNext > 80 && !nav.spoken.has(key + 'a')) {
    nav.spoken.add(key + 'a');
    const m = Math.round(dNext / 50) * 50;
    speak(`${m}メートル先、${next.verbal_transition_alert_instruction || next.instruction}`, next.parked ? [`d${m}`, 'parkAhead'] : [`d${m}`, zTurn(next.type)]);
  }
  if (dNext <= 60 && !nav.offLocked && !nav.spoken.has(key + 'b')) {
    nav.spoken.add(key + 'b');
    speak((next.verbal_pre_transition_instruction || next.instruction) + (two ? '。二段階右折に注意してください' : ''), next.parked ? ['parkSoon'] : ['soon', zTurn(next.type), ...(two ? ['twostage'] : [])]);
  }

  // 残り
  let remain = L.cum[L.cum.length - 1] - along;
  // 歩きは、歩きのルートの所要時間と同じ速さで（山道や階段は遅い）
  const walkSpeed = current.walk ? current.walk.trip.summary.length * 1000 / Math.max(1, current.walk.trip.summary.time) : 1.3;
  let remainT = remain / (nav.walking ? walkSpeed : (+settings.speed * 0.7) / 3.6);
  if (!nav.walking) {
    for (let k = nav.legIdx + 1; k < current.legs.length; k++) { remain += current.legs[k].cum.at(-1); remainT += current.legs[k].leg.summary.time; }
    if (current.walk) { remain += current.walk.trip.summary.length * 1000; remainT += current.walk.trip.summary.time; }
  } else {
    for (let k = nav.wLeg + 1; k < current.walk.legs.length; k++) { const d = current.walk.legs[k].cum.at(-1); remain += d; remainT += d / walkSpeed; }
  }
  const eta = new Date(Date.now() + remainT * 1000);
  $('#nav-remain').innerHTML = `<b>${fmtDist(remain)}</b> ・ ${fmtTime(remainT)}<br><small>到着 ${eta.getHours()}:${String(eta.getMinutes()).padStart(2, '0')}頃</small>`;

  // 経由地・目的地到着（ルートから離れているときは、ルートの終わりの近くに見えても着いたことにしない）
  if (L.cum.at(-1) - along < (nav.walking ? 15 : 30) && near.d < 60) {
    if (!nav.walking && nav.legIdx < current.legs.length - 1) {
      speak('経由地に到着しました', ['via']); nav.legIdx++; nav.mIdx = 0; nav.lastIdx = 0;
    } else if (nav.walking && nav.wLeg < current.walk.legs.length - 1) {
      speak('経由地に到着しました', ['via']); nav.wLeg++; nav.mIdx = 0; nav.lastIdx = 0;
    } else if (!nav.walking && current.walk) {
      // 原付を停める場所に着いた → 歩きのナビに切り替える
      const wt = current.walk.trip.summary.time;
      speak(`ここで原付を停めて、ここから歩きます。目的地まで歩いて約${fmtTime(wt)}です`, ['park']);
      toast(`🅿 ここで原付を停めて、歩いて約${fmtTime(wt)}`, 6000);
      Object.assign(nav, { walking: true, wLeg: 0, mIdx: 0, lastIdx: 0, spoken: new Set() });
      document.body.classList.add('walking');
      setPoiVisible(true);
      return navUpdate(p); // すぐ歩きの案内を出す
    } else { speak('目的地に到着しました。おつかれさまでした', ['arrive']); toast('到着しました'); endNav(true); return; }
  }
  // 進行方向を上にして、自分の位置を画面の下寄りに
  let k = near.i + 1;
  while (k < L.shape.length - 1 && L.cum[k] - along < 30) k++;
  const ahead = L.shape[Math.min(k, L.shape.length - 1)];
  let heading = haversine(pt, ahead) > 3 ? bearing(pt, ahead) : map.getBearing();
  if (p.speed > 2 && p.heading != null && !Number.isNaN(p.heading) && near.d > 25) heading = p.heading;
  meMarker?.setRotation(heading);
  // ルート固定中に外れたとき: 一番近いルートの点への向き（画面は進行方向が上なので、それに合わせて矢印を回す）と距離だけ出す
  const arrow = $('#nav-arrow');
  if (nav.offLocked) {
    const a = L.shape[near.i], b = L.shape[Math.min(near.i + 1, L.shape.length - 1)];
    const target = [a[0] + (b[0] - a[0]) * near.t, a[1] + (b[1] - a[1]) * near.t];
    arrow.textContent = '↑';
    arrow.style.transform = `rotate(${Math.round(bearing(pt, target) - heading)}deg)`;
    $('#nav-dist').textContent = fmtDist(near.d);
    $('#nav-text').textContent = 'ルートから外れています。矢印の方向のルートに戻ってください';
    $('#nav-warn').textContent = current.gpxFixed && nav.backBusy ? '↩ GPX の道順に戻る道を探しています…' : '🔒 ルート固定中（検索し直しません）';
    if (!nav.offSpoken) { nav.offSpoken = true; speak('ルートから外れました。ルートに戻ってください', ['offRoute']); }
  } else {
    arrow.style.transform = '';
    nav.offSpoken = false;
  }
  // 歩くときは平らにして少し引く（周りの名前や目印が見えるように）
  map.easeTo({ center: ll(pt), bearing: heading, pitch: nav.walking ? 0 : 45, zoom: nav.walking ? 17 : 17, padding: { top: nav.walking ? innerHeight * 0.3 : innerHeight * 0.45, bottom: 90, left: 0, right: 0 }, duration: 900 });
}

// ---- GPX の道順から外れたときの「戻る道」 ----
// 戻る先は、外れた所から 1km 先までの道順のうち今いる所に一番近い点の、さらに 150m 先（道順の進む向きに合流できるように）。
// 道順を大きく飛ばさないように、外れた所より手前・1km より先には戻らない
async function requestBackRoute(p, L, near) {
  nav.backBusy = true;
  const from = Math.min(nav.lastOnIdx || 0, L.shape.length - 1);
  let to = from;
  while (to < L.shape.length - 1 && L.cum[to] - L.cum[from] < 1000) to++;
  let i = nearestOnLine([p.lat, p.lon], L.shape, from, to + 1).i;
  const c0 = L.cum[i];
  while (i < L.shape.length - 1 && L.cum[i] - c0 < 150) i++;
  const target = L.shape[i];
  const h = (bearing(L.shape[Math.max(0, i - 1)], L.shape[Math.min(i + 1, L.shape.length - 1)]) + 360) % 360;
  const req = routeRequest([{ lat: p.lat, lon: p.lon, heading: nav.heading }, { lat: target[0], lon: target[1] }], [], {});
  req.alternates = 0;
  Object.assign(req.locations[1], { heading: Math.round(h), heading_tolerance: 60 }); // 道順と同じ向きで着く
  try {
    const res = await valhalla('/route', req);
    if (!nav.on || !nav.offLocked) return; // 探している間に道順に戻っていた
    const r = prepareTrip(res.trip);
    nav.back = { L: r.legs[0], rejoin: i, lastIdx: 0, mIdx: 0, off: 0, seq: (nav.back?.seq || 0) + 1 };
    setOverlay('backRoute', fc([lineFeature(r.shape)]));
    speak('GPX の道順に戻る道を案内します', ['backGuide']);
  } catch {
    // 道が見つからない・電波がない: 矢印の案内のまま、30 秒たったらもう一度探す
    nav.backRetryAt = Date.now() + 30000;
  } finally {
    nav.backBusy = false;
  }
}
function endBackRoute() {
  nav.back = null;
  setOverlay('backRoute', fc([]));
}
// 戻る道の案内。まだ戻る道の途中なら true、元の道順に戻ったら false（ふつうの案内を続ける）
function navBackUpdate(p, pt, L, near) {
  const B = nav.back.L, M = B.maneuvers;
  let nb = nearestOnLine(pt, B.shape, nav.back.lastIdx - 5, nav.back.lastIdx + 400);
  if (nb.d > 40) { const w = nearestOnLine(pt, B.shape); if (w.d < nb.d) nb = w; }
  const bAlong = B.cum[nb.i] + nb.t * ((B.cum[nb.i + 1] ?? B.cum[nb.i]) - B.cum[nb.i]);
  const bLeft = B.cum.at(-1) - bAlong;
  // 元の道順の上に戻った（または戻る道の終わりに着いた）→ 元の案内を再開。
  // ただし、戻る道が前に走った所を横切っただけなら戻ったことにしない（外れた所の 100m 手前より先で、道順に乗ったときだけ）
  const backOnAhead = near.d < 35 && L.cum[near.i] >= L.cum[Math.min(nav.lastOnIdx || 0, L.cum.length - 1)] - 100;
  if (backOnAhead || (bLeft < 30 && nb.d < 50)) {
    const rejoin = nav.back.rejoin;
    endBackRoute();
    const at = backOnAhead ? near.i : rejoin;
    Object.assign(nav, { offLocked: false, offCount: 0, paused: '', offSpoken: false, lastIdx: at, lastOnIdx: Math.max(nav.lastOnIdx || 0, at) });
    speak('GPX の道順に戻りました。案内を続けます', ['backResume']);
    return false;
  }
  nav.back.lastIdx = nb.i;
  // 戻る道からも外れたら、探し直す（20 秒に 1 回まで）
  if (nb.d > 50 && (p.acc ?? 0) < 60) {
    if (++nav.back.off >= 3 && !nav.backBusy && navigator.onLine && Date.now() >= nav.backRetryAt) {
      nav.backRetryAt = Date.now() + 20000;
      requestBackRoute(p, L, near);
    }
  } else nav.back.off = 0;
  // 戻る道の次の曲がり角
  while (nav.back.mIdx < M.length - 1 && M[nav.back.mIdx + 1].begin_shape_index <= nb.i) nav.back.mIdx++;
  const next = M[Math.min(nav.back.mIdx + 1, M.length - 1)];
  const isEnd = !next || [4, 5, 6].includes(next.type);
  const dNext = isEnd ? bLeft : Math.max(0, B.cum[next.begin_shape_index] - bAlong);
  const arrow = $('#nav-arrow');
  arrow.style.transform = '';
  arrow.textContent = isEnd ? '↩' : ICONS[next.type] || '↑';
  $('#nav-dist').textContent = fmtDist(dNext);
  $('#nav-text').textContent = isEnd ? '↩ この先で GPX の道順に戻ります' : `↩ ${next.instruction}`;
  $('#nav-warn').textContent = '↩ GPX の道順に戻る道を案内中（戻ったら元の案内を続けます）';
  if (!isEnd) {
    const key = `back${nav.back.seq}-${nav.back.mIdx + 1}`;
    if (dNext < 300 && dNext > 80 && !nav.spoken.has(key + 'a')) {
      nav.spoken.add(key + 'a');
      const m = Math.round(dNext / 50) * 50;
      speak(`${m}メートル先、${next.verbal_transition_alert_instruction || next.instruction}`, [`d${m}`, zTurn(next.type)]);
    }
    if (dNext <= 60 && !nav.spoken.has(key + 'b')) {
      nav.spoken.add(key + 'b');
      speak(next.verbal_pre_transition_instruction || next.instruction, ['soon', zTurn(next.type)]);
    }
  }
  // 残り: 戻る道 ＋ 戻った所から先の道順
  let remain = bLeft + (L.cum.at(-1) - L.cum[nav.back.rejoin]);
  for (let k = nav.legIdx + 1; k < current.legs.length; k++) remain += current.legs[k].cum.at(-1);
  const remainT = remain / ((+settings.speed * 0.7) / 3.6);
  const eta = new Date(Date.now() + remainT * 1000);
  $('#nav-remain').innerHTML = `<b>${fmtDist(remain)}</b> ・ ${fmtTime(remainT)}<br><small>到着 ${eta.getHours()}:${String(eta.getMinutes()).padStart(2, '0')}頃</small>`;
  // 進行方向を上に（戻る道の 30m 先を向く）
  let k = nb.i + 1;
  while (k < B.shape.length - 1 && B.cum[k] - bAlong < 30) k++;
  const ahead = B.shape[Math.min(k, B.shape.length - 1)];
  let heading = haversine(pt, ahead) > 3 ? bearing(pt, ahead) : map.getBearing();
  if (p.speed > 2 && p.heading != null && !Number.isNaN(p.heading) && nb.d > 25) heading = p.heading;
  meMarker?.setRotation(heading);
  map.easeTo({ center: ll(pt), bearing: heading, pitch: 45, zoom: 17, padding: { top: innerHeight * 0.45, bottom: 90, left: 0, right: 0 }, duration: 900 });
  return true;
}

async function reroute(p) {
  if (current?.gpxFixed) return; // GPX の道順そのままのときは検索し直さない
  nav.rerouting = true;
  toast('ルートを再検索中…');
  speak('ルートを再検索します', ['reroute']);
  // 原付で行く経由地・経由点のうち、まだ通っていないもの（今のルートを作ったときの地点から。再検索を重ねても飛ばさない）
  const plan = current.plan || { vias: (tripPlan().ride || []).slice(0, -1), through: [] };
  const remainingVias = plan.vias.slice(nav.legIdx);
  const through = remainingThrough(plan.through);
  planRoute.lastError = null;
  const r = await planRoute({ start: { lat: p.lat, lon: p.lon, name: '現在地', heading: nav.heading }, remainingVias, through, quiet: true, keepView: true });
  if (r) Object.assign(nav, { legIdx: 0, mIdx: 0, lastIdx: 0, offCount: 0, spoken: new Set(), fails: 0, retryAt: 0, paused: '' });
  else {
    // 失敗（電波が弱いなど）: 連打しないよう 15秒 → 30秒 → 60秒… と間をあけて、それまでは元のルートで案内
    nav.fails++;
    nav.retryAt = Date.now() + Math.min(15000 * 2 ** (nav.fails - 1), 120000);
    // Valhalla が「道が見つからない」と答えた（原付で入れない道にいるなど）のか、電波のせいで届かなかったのか
    const noPath = navigator.onLine && planRoute.lastError?.fatal;
    if (noPath) {
      nav.paused = '⚠ この場所からのルートが見つかりません。元のルートで案内中（少し進んでからもう一度試します）';
      if (nav.fails === 1) speak('この場所からはルートが見つかりません。少し進んでからもう一度試します', ['rerouteNoPath']);
    } else {
      nav.paused = '📵 再検索できませんでした。元のルートで案内中（少ししてからもう一度試します）';
      if (nav.fails === 1) speak('再検索できませんでした。電波の良い場所で、もう一度試します', ['rerouteFail']);
    }
  }
  nav.rerouting = false;
}
// 電波が戻ったら、すぐ再検索できるようにする
addEventListener('online', () => { nav.retryAt = 0; nav.fails = 0; nav.paused = ''; });

// ===== スマホに送る（QR） =====
// パソコンで決めた地点・設定を URL（#r=…）に詰めて QR コードにする。アカウントもサーバーも不要。
// スマホは同じ条件でルートを出し直す（ルートの線そのものは大きすぎて QR に入らないため）
const SHARE_KEYS = ['vehicle', 'speed', 'primary', 'hills', 'turns', 'avoidTwoStage'];
const packPlace = (p) => p && { n: p.name, a: +p.lat.toFixed(6), o: +p.lon.toFixed(6), ...(p.noVehicle ? { nv: 1 } : {}), ...(p.publicOnly ? { po: 1 } : {}) };
const unpackPlace = (p) => p && { name: p.n, lat: p.a, lon: p.o, ...(p.nv ? { noVehicle: true } : {}), ...(p.po ? { publicOnly: true } : {}) };
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const pipeBytes = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

// 共有 URL に入れる GPX の道順。地図の道に合わせた後のルートの線を使う（GPS のゆらぎがないので、少ない点で同じ道を表せる）。
// 長いと QR が細かくなりすぎて読めないので、polyline が TRACK_CHARS 文字に収まるまで間引く
const TRACK_CHARS = 450; // 1 文字 ≒ URL 1.4 文字。これで URL は 1000 文字前後（QR が細かくなりすぎない）
const packedTracks = new WeakMap();
function packTrack(name, pts) {
  if (packedTracks.has(pts)) return packedTracks.get(pts);
  // 始まりと終わりの 200m は間引かない（点が少ないと、受け取った側で地図の道に合わせるとき隣の道に乗ってしまう）
  const cum = cumDist(pts), ends = pts.map((p, i) => i).filter((i) => cum[i] < 200 || cum.at(-1) - cum[i] < 200);
  let tol = 0, keep = pts.map((p, i) => i), enc = encode6(pts, 1e5);
  while (enc.length > TRACK_CHARS && keep.length > 2 && tol < 2000) {
    tol = tol ? tol * 1.2 : 3;
    keep = [...new Set([...simplifyIdx(pts, tol), ...ends])].sort((a, b) => a - b);
    enc = encode6(keep.map((i) => pts[i]), 1e5);
  }
  const out = { n: name, p: enc, f: 1 };
  packedTracks.set(pts, out);
  return out;
}
async function shareUrl() {
  const data = {
    v: 1, f: packPlace(places.from), w: places.vias.filter(Boolean).map(packPlace), t: packPlace(places.to),
    md: [...[...$('#vias').children].filter((r, i) => places.vias[i]).map((r) => r.querySelector('.mode').dataset.mode), $('#mode-to').dataset.mode].map((m) => m === 'walk' ? 1 : 0), ...(places.park ? { pk: packPlace(places.park) } : {}),
    s: Object.fromEntries(SHARE_KEYS.map((k) => [k, settings[k]])),
    // 経由点 [緯度, 経度, 区間, 向き, GPX から作った点なら 1] とルート固定
    ...(places.through.length && !gpxTrack?.fixed ? { th: places.through.map((t) => [+t.lat.toFixed(6), +t.lon.toFixed(6), t.leg, ...(t.heading != null || t.imported ? [t.heading != null ? Math.round(t.heading) : null] : []), ...(t.imported ? [1] : [])]) } : {}),
    // GPX の道順（そのままルートにする線）。間引いて 1e5 精度の polyline にする
    ...(gpxTrack?.fixed ? { g: packTrack(gpxTrack.name, current?.gpxFixed ? current.shape : gpxTrack.pts) } : {}),
    ...(singleRoute ? { one: 1 } : {}),
    ...(routeLock ? { lk: 1 } : {}),
    k: current && { len: +current.trip.summary.length.toFixed(2), turns: current.turns },
  };
  let bytes = new TextEncoder().encode(JSON.stringify(data)), tag = 'j';
  // 縮めると QR が細かくなりすぎず読み取りやすい（古いブラウザはそのまま）
  if ('CompressionStream' in window) { bytes = await pipeBytes(bytes, new CompressionStream('deflate-raw')); tag = 'z'; }
  return location.origin + location.pathname + '#r=' + tag + b64url(bytes);
}

let qrLib = null;
const loadQr = () => qrLib ??= new Promise((res, rej) => {
  const sc = el('script', { src: 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js' });
  sc.onload = () => res(window.qrcode); sc.onerror = () => { qrLib = null; rej(new Error('QR')); };
  document.head.append(sc);
});

$('#btn-share').onclick = async () => {
  if (!places.to) return;
  const url = await shareUrl();
  $('#share-url').value = url;
  $('#qr').replaceChildren();
  $('#share').showModal();
  try {
    const qr = (await loadQr())(0, 'L'); // 0 = 大きさは自動
    qr.addData(url); qr.make();
    // GPX の線などで長いときは、細かくなるので大きめに出す
    $('#qr').append(el('img', { src: qr.createDataURL(4, 2), alt: 'ルートの QR コード', className: url.length > 900 ? 'big' : '' }));
  } catch { $('#qr').textContent = 'QR コードを作れませんでした。下のリンクをコピーして送ってください'; }
};
$('#btn-copy').onclick = async (e) => {
  e.preventDefault();
  try { await navigator.clipboard.writeText($('#share-url').value); toast('リンクをコピーしました'); }
  catch { $('#share-url').select(); }
};

// QR・共有リンクから開いたとき: 地点と設定を入れてルートを出す
// 開いたときだけでなく、アプリを開いたままリンクを開いた（# の後ろだけ変わった）ときも読む（hashchange）
async function receiveShared() {
  const h = location.hash;
  if (!h.startsWith('#r=')) return;
  history.replaceState(null, '', location.pathname + location.search); // 再読み込みでまた読まないように
  const fail = (why) => { toast(`受け取ったルートを開けませんでした（${why}）。パソコンでもう一度「スマホに送る」を押して、リンクを送り直してください`, 9000); };
  if (nav.on) return toast('ナビ中なので、受け取ったルートは開きませんでした。ナビを終了してからもう一度リンクを開いてください', 7000);
  const m = h.match(/^#r=([jz])([A-Za-z0-9_-]+)$/);
  if (!m) return fail('リンクが途中で切れているか、余計な文字が入っています');
  let data;
  try {
    let bytes = unb64url(m[2]);
    if (m[1] === 'z') {
      if (!('DecompressionStream' in window)) return fail('このブラウザは古くて読めません。Chrome で開いてください');
      bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw'));
    }
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return fail('リンクが途中で切れているかもしれません'); }
  try {
    if (!data?.t) return fail('目的地が入っていません');
    for (const k of SHARE_KEYS) if (data.s && k in data.s) settings[k] = data.s[k];
    save('settings', settings);
    // 前に出していたルートや地点は消す
    places.vias = [];
    $('#vias').replaceChildren();
    setPark(null, false);
    setPlace('from', unpackPlace(data.f), $('#from'));
    (data.w || []).forEach((v, i) => addViaField(unpackPlace(v), data.md?.[i] ? 'walk' : 'moped'));
    setMode($('#mode-to'), data.md?.[(data.w || []).length] ? 'walk' : 'moped');
    setPlace('to', unpackPlace(data.t), $('#to'));
    if (data.pk) setPark(unpackPlace(data.pk), false);
    // GPX の道順があるときは、その線そのものがルート（前の版の URL にあった、GPX から作った経由点は使わない）
    gpxTrack = data.g ? { name: data.g.n || 'GPX', pts: decode6(data.g.p, 1e5), fixed: true } : null;
    if (gpxTrack && gpxTrack.pts.length < 2) return fail('GPX の道順が読めません');
    singleRoute = !!data.one;
    places.through = gpxTrack ? [] : (data.th || []).map(([lat, lon, leg, heading, imp]) => ({ lat, lon, leg, ...(heading != null ? { heading } : {}), ...(imp ? { imported: true } : {}) }));
    setOverlay('gpx', fc(gpxTrack ? [lineFeature(gpxTrack.pts)] : []));
    setRouteLock(!!data.lk, false);
    drawPins();
  } catch (e) { console.warn(e); return fail('中身を読めませんでした'); }
  const go = async () => {
    const r = await planRoute({ prefer: data.k });
    // planRoute は失敗したとき理由を出す。何も出さずに終わったとき（ほかの検索に負けたなど）だけ、ここで知らせる
    if (!r && $('#toast').hidden) toast('受け取ったルートを出せませんでした。「ルート検索」を押してください', 6000);
  };
  toast('パソコンから受け取ったルートを出しています…', 10000);
  // 出発地が空 = 現在地から。スマホの現在地が取れるのを待つ（取れないときは知らせる）
  if (places.from || me || gpxTrack) go();
  else {
    const t = setTimeout(() => toast('現在地が取れないので、出発地を入れて「ルート検索」を押してください', 8000), 15000);
    onPosition.push(function once() { clearTimeout(t); setTimeout(() => onPosition.splice(onPosition.indexOf(once), 1)); go(); });
  }
}
addEventListener('hashchange', () => receiveShared());

// ===== 設定ダイアログ =====
const dlg = $('#settings');
const form = dlg.querySelector('form');
$('#btn-settings').onclick = () => {
  for (const [k, v] of Object.entries(settings)) {
    const f = form.elements[k]; if (!f) continue;
    if (f.type === 'checkbox') f.checked = !!v; else f.value = v;
  }
  form.elements.speedOut.value = settings.speed;
  dlg.showModal();
};
form.elements.speed.oninput = () => (form.elements.speedOut.value = form.elements.speed.value);
form.elements.vehicle.onchange = () => {
  const v = form.elements.vehicle.value;
  form.elements.speed.value = form.elements.speedOut.value = v === '1' ? 30 : 50;
};
dlg.addEventListener('close', () => {
  const before = JSON.stringify(settings);
  for (const k of Object.keys(DEFAULTS)) {
    const f = form.elements[k]; if (!f) continue;
    settings[k] = f.type === 'checkbox' ? f.checked : f.type === 'range' ? +f.value : f.value;
  }
  save('settings', settings);
  $('#btn-mute').textContent = settings.voice ? '🔊' : '🔇';
  if (settings.theme !== JSON.parse(before).theme) applyTheme();
  if (JSON.stringify({ ...settings, theme: 0 }) !== JSON.stringify({ ...JSON.parse(before), theme: 0 })) {
    if (places.to && current) planRoute();
  }
});
$('#btn-mute').textContent = settings.voice ? '🔊' : '🔇';

receiveShared();
receiveRouteParam();

// ベータ版のお知らせ（初めて開いたときだけ）
if (!load('betaNoticeSeen', false)) {
  $('#beta').showModal();
  $('#beta').addEventListener('close', () => save('betaNoticeSeen', true), { once: true });
}

// ===== PWA =====
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
