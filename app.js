/* EVER DApp — 纯前端，直接读写合约。没有后端，没有私钥。 */
(function () {
'use strict';
const { ethers } = window;
const CFG = window.EVER_CONFIG;
const NET = CFG.networks[CFG.active];
const A = NET.a;
const CHAIN_ID = parseInt(NET.chainIdHex, 16);
const ZERO = ethers.ZeroAddress;
const MAX = ethers.MaxUint256;
const E18 = 10n ** 18n;

// ------------------------------------------------------------------ ABI
const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function totalSupply() view returns (uint256)'];
const ABI = {
  entry: ['function register(address sponsor)', 'function buy(address sponsor,uint256 amount,uint256 minEver,uint256 deadline)'],
  ledger: [
    'function isMember(address) view returns (bool)', 'function sponsorOf(address) view returns (address)',
    'function members(address) view returns (address sponsor,bool registered,bool hasBought,bool exited,uint32 round,uint32 activeOrders,uint256 invested,uint256 income)',
    'event Registered(address indexed user,address indexed sponsor)',
  ],
  factory: ['function ordersOf(address) view returns (address[])'],
  order: [
    'function daysDone() view returns (uint32)', 'function startDay() view returns (uint32)', 'function perDay() view returns (uint256)',
    'function tracked() view returns (uint256)', 'function closed() view returns (bool)', 'function settled() view returns (bool)', 'function round() view returns (uint32)',
    'function buyToday()', 'function sell(uint256 amount,bool toUsdt,uint256 minOut,uint256 deadline)',
  ],
  dist: [
    'function pendingOf(uint8,address) view returns (uint256)', 'function weight(uint8,address) view returns (uint256)',
    'function nodes(address) view returns (uint256)', 'function nodeEarnedUsdt(address) view returns (uint256)',
    'function claimLP()', 'function claimHold()', 'function claimNode()',
  ],
  bonus: [
    'function currentMonth() view returns (uint256)', 'function nextToSettle() view returns (uint256)',
    'function refs(uint256,address) view returns (uint256)', 'function pending(uint256,address) view returns (uint256 shares,uint256 amount)',
    'function claim(uint256 month)',
  ],
  nodes: ['function buy(uint256 count)'],
  lpm: ['function units(address) view returns (uint256)', 'function add(uint256 amount,bool useUsdt,uint256 minUnits,uint256 deadline)', 'function remove(uint256 u,uint256 minVaultOut,uint256 deadline)'],
  guard: [
    'function twapPrice() view returns (uint256)', 'function spotPrice() view returns (uint256)', 'function obsMainTime() view returns (uint256)', 'function obsE() view returns (uint256)', 'function obsV() view returns (uint256)', 'function observe()',
    'function lpValueUsdt(uint256) view returns (uint256)', 'function everValueUsdt(uint256) view returns (uint256)',
    'function minEverForVault(uint256) view returns (uint256)', 'function minVaultForEver(uint256) view returns (uint256)',
  ],
  pair: ['function getReserves() view returns (uint112,uint112,uint32)', 'function token0() view returns (address)', 'function totalSupply() view returns (uint256)'],
  router: ['function getAmountsOut(uint256,address[]) view returns (uint256[])'],
};

// ------------------------------------------------------------------ 状态
const S = {
  lang: 'zh', page: 'home', account: null, signer: null, bp: null,
  d: {}, ready: false, loading: false,
  sellOpen: false, hOpen: {}, sellUsdt: true, sellPct: 100, histOpen: false,
  mode: 'auto', slip: 30,
  lpTab: 'add', lpUseUsdt: true, lpPct: 100,
  buyAmt: '', lpAmt: '', nodeQty: 1,
  team: null, bonusModal: null,
  toasts: [],
};
try { S.mode = localStorage.getItem('ever_mode') || 'auto'; } catch (e) {}
const HK = () => 'ever_hist_' + CHAIN_ID + '_' + (S.account || '');
function histGet() { try { return JSON.parse(localStorage.getItem(HK()) || '[]'); } catch (e) { return []; } }
function histAdd(label, hash) { try { const h = histGet(); h.unshift({ t: Date.now(), l: label, h: hash }); localStorage.setItem(HK(), JSON.stringify(h.slice(0, 100))); } catch (e) {} }

const $ = (s, r) => (r || document).querySelector(s);
// 底池还浅的时候，限制单笔金额（项目方自己加厚底池时，网址后面加 ?nolimit=1 即可不限）
const NOLIMIT = /[?&]nolimit=1/.test(location.search);
function poolU() { const d = S.d; return d.rVault && d.spot ? Number(ethers.formatUnits((2n * d.rVault * d.spot) / E18, 18)) : 0; }
function maxBuyU() { return NOLIMIT ? Infinity : poolU() * 0.1; }
function maxLpU() { return NOLIMIT ? Infinity : poolU() * 0.2; }
function lpAmtU() { const a = parseFloat(S.lpAmt) || 0, p = S.d.spot ? Number(ethers.formatUnits(S.d.spot, 18)) : 0; return S.lpUseUsdt ? a : a * p; }
const fmtU = (x) => Math.floor(x * 100) / 100;
const configured = !!(A.ever && A.entry && A.ledger && A.guard && A.dist && A.factory && A.bonus && A.lpm && A.nodes && A.pair);

// ------------------------------------------------------------------ 语言
function detectLang() {
  let l = null;
  try { l = localStorage.getItem('ever_lang'); } catch (e) {}
  if (l && I18N[l]) return l;
  const n = (navigator.language || 'en').toLowerCase();
  if (n.startsWith('zh')) return /tw|hk|hant/.test(n) ? 'tw' : 'zh';
  const m = { en: 'en', ms: 'ms', hi: 'hi', vi: 'vi', th: 'th', ja: 'ja', ko: 'ko', id: 'id' };
  return m[n.slice(0, 2)] || 'en';
}
function t(k, p) {
  let s = (I18N[S.lang] && I18N[S.lang][k]) || I18N.en[k] || k;
  if (p) for (const x in p) s = s.split('{' + x + '}').join(p[x]);
  return s;
}
const LOCALES = { zh: 'zh-CN', en: 'en-US', ms: 'ms-MY', hi: 'hi-IN', vi: 'vi-VN', th: 'th-TH', ja: 'ja-JP', ko: 'ko-KR', id: 'id-ID', tw: 'zh-TW' };

// ------------------------------------------------------------------ 工具
function num(wei, dp) {
  const v = Number(ethers.formatUnits(wei || 0n, 18));
  return v.toLocaleString(LOCALES[S.lang] || 'en-US', { maximumFractionDigits: dp == null ? 2 : dp });
}
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function safe(p, def) { try { return await p; } catch (e) { return def; } }
function errMsg(e) {
  if (!e) return '';
  if (e.code === 'ACTION_REJECTED' || e.code === 4001) return 'rejected';
  let raw = ''; try { raw = JSON.stringify(e, (k, v) => (typeof v === 'bigint' ? v.toString() : v)); } catch (x) {} raw += String(e.message || '');
  const hx = raw.match(/0x08c379a0[0-9a-fA-F]+/);
  if (hx) { try { return ethers.AbiCoder.defaultAbiCoder().decode(['string'], '0x' + hx[0].slice(10))[0].slice(0, 140); } catch (x) {} }
  let m = e.reason || (e.info && e.info.error && e.info.error.message) || e.shortMessage || e.message || String(e);
  m = String(m).replace(/^execution reverted:?\s*/i, '').replace(/\(action=.*$/s, '');
  m = m.replace(/:?\s*0x[0-9a-fA-F]{20,}/g, '').trim();
  return m.slice(0, 140);
}
let TOFF = 0; // 链上时间和手机时间的差（手机时钟不准也不会误报"过期"）
async function syncTime() { const b = await safe(rp.getBlock('latest'), null); if (b) TOFF = b.timestamp - Math.floor(Date.now() / 1000); }
function dl() { return Math.floor(Date.now() / 1000) + TOFF + 20 * 60; }
function toast(msg, kind, ms) {
  const id = Math.random();
  S.toasts.push({ id, msg, kind: kind || 'info' });
  drawToasts();
  if (ms !== 0) setTimeout(() => { S.toasts = S.toasts.filter((x) => x.id !== id); drawToasts(); }, ms || 4500);
  return id;
}
function clearToast(id) { S.toasts = S.toasts.filter((x) => x.id !== id); drawToasts(); }
function drawToasts() {
  const el = $('#toasts');
  if (el) el.innerHTML = S.toasts.map((x) => `<div class="toast ${x.kind}">${esc(x.msg)}</div>`).join('');
}

// ------------------------------------------------------------------ 合约对象
let rp, R = {}, W = {};
function initContracts() {
  rp = new ethers.JsonRpcProvider(NET.rpc, CHAIN_ID, { staticNetwork: true, batchMaxCount: 20 });
  const mk = (addr, abi, runner) => new ethers.Contract(addr, abi, runner);
  R = {
    usdt: mk(A.usdt, ERC20, rp), vault: mk(A.vault, ERC20, rp), ever: mk(A.ever || ZERO, ERC20, rp),
    router: mk(A.router, ABI.router, rp),
  };
  if (configured) {
    R.entry = mk(A.entry, ABI.entry, rp); R.ledger = mk(A.ledger, ABI.ledger, rp); R.factory = mk(A.factory, ABI.factory, rp);
    R.dist = mk(A.dist, ABI.dist, rp); R.bonus = mk(A.bonus, ABI.bonus, rp); R.nodes = mk(A.nodes, ABI.nodes, rp);
    R.lpm = mk(A.lpm, ABI.lpm, rp); R.guard = mk(A.guard, ABI.guard, rp); R.pair = mk(A.pair, ABI.pair, rp);
  }
}
// 写交易前，先用我们自己的节点算好 gas（并提前发现会失败的原因）。
// 手机钱包自带的节点常常慢半拍或报 "could not coalesce error"，这样就不依赖它。
function wrapW(c) {
  const rc = new ethers.Contract(c.target, c.interface, rp), o = { target: c.target, interface: c.interface, getAddress: () => c.getAddress() };
  c.interface.forEachFunction((f) => {
    const n = f.name; if (o[n]) return;
    if (f.stateMutability === 'view' || f.stateMutability === 'pure') { o[n] = (...a) => c[n](...a); return; }
    const fn = async (...args) => {
      let gas, last;
      for (let i = 0; i < 3 && gas === undefined; i++) {
        try { gas = await rc[n].estimateGas(...args, { from: S.account }); } catch (e) { last = e; if (i < 2) await sleep(2500); }
      }
      if (gas === undefined) throw last;
      return c[n](...args, { gasLimit: (gas * 13n) / 10n + 30000n });
    };
    fn.staticCall = (...a) => rc[n].staticCall(...a, { from: S.account });
    o[n] = fn;
  });
  return o;
}
function initSigner() {
  const mk = (addr, abi) => new ethers.Contract(addr, abi, S.signer);
  W = {
    usdt: wrapW(mk(A.usdt, ERC20)), vault: wrapW(mk(A.vault, ERC20)),
    entry: wrapW(mk(A.entry, ABI.entry)), dist: wrapW(mk(A.dist, ABI.dist)), bonus: wrapW(mk(A.bonus, ABI.bonus)), nodes: wrapW(mk(A.nodes, ABI.nodes)),
    lpm: wrapW(mk(A.lpm, ABI.lpm)), guard: wrapW(mk(A.guard, ABI.guard)),
  };
}
const orderW = (addr) => wrapW(new ethers.Contract(addr, ABI.order, S.signer));
const orderR = (addr) => new ethers.Contract(addr, ABI.order, rp);

// ------------------------------------------------------------------ 钱包
async function ensureChain() {
  const eth = window.ethereum;
  const cur = await eth.request({ method: 'eth_chainId' });
  if (parseInt(cur, 16) === CHAIN_ID) return true;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: NET.chainIdHex }] });
  } catch (e) {
    if (e && (e.code === 4902 || /Unrecognized|not added|unknown chain/i.test(e.message || ''))) {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [{ chainId: NET.chainIdHex, chainName: NET.name, nativeCurrency: NET.currency, rpcUrls: [NET.rpc], blockExplorerUrls: [NET.explorer] }],
      });
    } else throw e;
  }
  return true;
}
async function afterConnect(accs) {
  if (!accs || !accs.length) return;
  S.bp = new ethers.BrowserProvider(window.ethereum, 'any');
  S.signer = await S.bp.getSigner(accs[0]);
  S.account = ethers.getAddress(accs[0]);
  initSigner();
  try { localStorage.setItem('ever_conn', '1'); } catch (e) {}
  await refresh();
}
async function connect() {
  if (!window.ethereum) { toast(t('need_wallet'), 'err', 8000); return; }
  try {
    S.connecting = true; render();
    const accs = await window.ethereum.request({ method: 'eth_requestAccounts' });
    await ensureChain();
    await afterConnect(accs);
  } catch (e) {
    const m = errMsg(e); if (m !== 'rejected') toast(t('tx_fail', { e: m }), 'err');
  } finally { S.connecting = false; render(); }
}
async function tryRestore() {
  if (!window.ethereum) return;
  let was = false; try { was = localStorage.getItem('ever_conn') === '1'; } catch (e) {}
  if (!was) return;
  try {
    const accs = await window.ethereum.request({ method: 'eth_accounts' });
    const cur = await window.ethereum.request({ method: 'eth_chainId' });
    if (accs.length && parseInt(cur, 16) === CHAIN_ID) await afterConnect(accs);
  } catch (e) {}
}
function hookWallet() {
  if (!window.ethereum || !window.ethereum.on) return;
  window.ethereum.on('accountsChanged', (a) => { if (!a.length) { S.account = null; S.signer = null; S.d = {}; render(); } else afterConnect(a); });
  window.ethereum.on('chainChanged', () => { location.reload(); });
}

// ------------------------------------------------------------------ 交易辅助
async function runTx(fn, label) {
  let id = toast(t('tx_confirm'), 'info', 0);
  try {
    await ensureChain();
    await syncTime();
    let r;
    try { r = await fn(); }
    catch (e) {
      if (errMsg(e) === 'rejected') throw e;
      await sleep(3500);           // 钱包节点有时慢一拍（刚授权完），再试一次
      r = await fn();
    }
    clearToast(id); id = toast(t('tx_pending'), 'info', 0);
    await r.wait();
    clearToast(id); toast(t('tx_ok'), 'ok');
    if (label) histAdd(label, r.hash);
    S.hist = null;
    return true;
  } catch (e) {
    clearToast(id);
    const m = errMsg(e); if (m !== 'rejected') toast(t('tx_fail', { e: m }), 'err', 9000);
    return false;
  }
}
async function ensureFresh() {
  // 价格记录要跟得上池子的变化。离上次记录满 5 分钟才能更新；池子刚大变动、还不能更新时，自动等到可以更新再继续。
  const upd = async () => {
    const id = toast(t('refresh_price'), 'info', 0);
    try { const r = await W.guard.observe(); await r.wait(); } catch (e) {}
    clearToast(id);
  };
  for (let round = 0; round < 3; round++) {
    let oE = 0n, oV = 0n, oT = 0, rs, t0, now = 0;
    try {
      [oE, oV, oT, rs, t0] = await Promise.all([R.guard.obsE(), R.guard.obsV(), R.guard.obsMainTime().then(Number), R.pair.getReserves(), R.pair.token0()]);
      now = (await rp.getBlock('latest')).timestamp;
    } catch (e) { await upd(); return; }
    if (now >= oT + 300) { await upd(); return; }
    const v0 = t0.toLowerCase() === A.vault.toLowerCase();
    const rV = v0 ? rs[0] : rs[1], rE = v0 ? rs[1] : rs[0];
    let dev = 1;
    if (oE > 0n && oV > 0n && rE > 0n) { const a = Number(rV) / Number(rE), b = Number(oV) / Number(oE); dev = a > b ? a / b : b / a; }
    if (dev < 1.3) return;
    const wait = Math.max(5, oT + 300 - now + 6);
    const id = toast(t('wait_price', { s: wait }), 'info', 0);
    await new Promise(r => setTimeout(r, wait * 1000));
    clearToast(id);
  }
  await upd();
}
async function ensureAllowance(token, spender, need) {
  const cur = await token.allowance(S.account, spender);
  if (cur >= need) return true;
  const id = toast(t('approving'), 'info', 0);
  try {
    const c = wrapW(new ethers.Contract(await token.getAddress(), ERC20, S.signer));
    const r = await c.approve(spender, MAX); await r.wait(); clearToast(id); return true;
  } catch (e) {
    clearToast(id); const m = errMsg(e); if (m !== 'rejected') toast(t('tx_fail', { e: m }), 'err', 9000); return false;
  }
}

// ------------------------------------------------------------------ 数据
const todayNum = () => Math.floor(Date.now() / 1000 / 86400);
async function loadPublic() {
  if (!configured) return;
  const d = S.d;
  d.obs = Number(await safe(R.guard.obsMainTime(), 0n));
  d.botOk = Math.floor(Date.now() / 1000) - d.obs < 30 * 60;
  d.price = await safe(R.guard.twapPrice(), 0n);
  const rs = await safe(R.pair.getReserves(), null), t0 = await safe(R.pair.token0(), null);
  if (rs && t0) { const v0 = t0.toLowerCase() === A.vault.toLowerCase(); d.rVault = v0 ? rs[0] : rs[1]; d.rEver = v0 ? rs[1] : rs[0]; }
  d.spot = await safe(R.guard.spotPrice(), 0n);
}
async function loadUser() {
  if (!configured || !S.account) return;
  const d = S.d, u = S.account;
  const [m, usdtBal, vaultBal, nodes, earned, pLP, pHold, pNode, wLP, wHold, units, orders, month, nextSettle] = await Promise.all([
    safe(R.ledger.members(u), null), safe(R.usdt.balanceOf(u), 0n), safe(R.vault.balanceOf(u), 0n),
    safe(R.dist.nodes(u), 0n), safe(R.dist.nodeEarnedUsdt(u), 0n),
    safe(R.dist.pendingOf(0, u), 0n), safe(R.dist.pendingOf(1, u), 0n), safe(R.dist.pendingOf(2, u), 0n),
    safe(R.dist.weight(0, u), 0n), safe(R.dist.weight(1, u), 0n),
    safe(R.lpm.units(u), 0n), safe(R.factory.ordersOf(u), []), safe(R.bonus.currentMonth(), 0n), safe(R.bonus.nextToSettle(), 0n),
  ]);
  d.m = m; d.usdtBal = usdtBal; d.vaultBal = vaultBal; d.nodes = nodes; d.nodeEarned = earned;
  d.pLP = pLP; d.pHold = pHold; d.pNode = pNode; d.units = units; d.month = Number(month); d.nextSettle = Number(nextSettle);
  const [lpVal, holdVal, lpTotal] = await Promise.all([
    units > 0n ? safe(R.guard.lpValueUsdt(units), 0n) : 0n,
    wHold > 0n ? safe(R.guard.everValueUsdt(wHold), 0n) : 0n,
    safe(R.pair.totalSupply(), 0n),
  ]);
  d.lpValContract = lpVal; d.holdVal = holdVal; d.lpTotal = lpTotal;
  // 订单
  const today = todayNum();
  d.orders = await Promise.all(orders.map(async (addr, i) => {
    const o = orderR(addr);
    const [days, start, perDay, tracked, closed, settled, round] = await Promise.all([
      safe(o.daysDone(), 0n), safe(o.startDay(), 0n), safe(o.perDay(), 0n), safe(o.tracked(), 0n),
      safe(o.closed(), false), safe(o.settled(), false), safe(o.round(), 0n),
    ]);
    const due = Math.min(365, today - Number(start) + 1);
    return { addr, n: i + 1, days: Number(days), start: Number(start), size: perDay * 365n * 5n, tracked, closed, settled, round: Number(round), boughtToday: Number(days) >= due };
  }));
  // 活跃奖金：最近 6 个已结算的月份
  d.bonusMonths = [];
  for (let k = d.nextSettle - 1; k >= Math.max(0, d.nextSettle - 6); k--) {
    const p = await safe(R.bonus.pending(k, u), [0n, 0n]);
    if (p[1] > 0n) d.bonusMonths.push({ month: k, shares: Number(p[0]), amount: p[1] });
  }
  d.bonusTotal = d.bonusMonths.reduce((a, x) => a + x.amount, 0n);
  d.refsNow = Number(await safe(R.bonus.refs(d.month, u), 0n));
  d.sponsor = m && m.registered ? m.sponsor : ZERO;
}
// 给用户看的数字：直接按「当前池子 + 当前价格」算，实时的，不用快照
function live() {
  const d = S.d; if (!d.rVault || !d.rEver || !d.spot) return;
  const usd = (v) => (v * d.spot) / E18;
  d.lpVal = d.lpTotal > 0n ? usd((2n * d.rVault * (d.units || 0n)) / d.lpTotal) : 0n;
  d.everVaultOf = (e) => (e * d.rVault) / d.rEver;
  d.everUsd = (e) => usd((e * d.rVault) / d.rEver);
}
const LPIN = () => 'ever_lpin_' + CHAIN_ID + '_' + (S.account || '');
function lpInGet() { try { return parseFloat(localStorage.getItem(LPIN()) || '0') || 0; } catch (e) { return 0; } }
function lpInSet(v) { try { localStorage.setItem(LPIN(), String(Math.max(0, v))); } catch (e) {} }
async function refresh() {
  if (S.loading) return;
  S.loading = true;
  try { await Promise.all([loadPublic(), loadUser()]); live(); S.ready = true; }
  finally { S.loading = false; }
  render();
  maybeBonusModal();
  if (S.account && S.ready && !S.hist && !S.histLoading) loadHistory();
}

// ---- 团队（读 Registered 事件，本地缓存）
async function loadTeam(force) {
  if (!configured || !S.account) return;
  const key = 'ever_team_' + CHAIN_ID + '_' + A.ledger;
  let cache = { last: NET.startBlock - 1, regs: [] };
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && c.regs && !force) cache = c; } catch (e) {}
  const head = await rp.getBlockNumber();
  const STEP = 4000;
  const jobs = [];
  for (let f = cache.last + 1; f <= head; f += STEP) jobs.push([f, Math.min(head, f + STEP - 1)]);
  const out = [];
  for (let i = 0; i < jobs.length; i += 6) {
    const part = await Promise.all(jobs.slice(i, i + 6).map((j) => safe(R.ledger.queryFilter(R.ledger.filters.Registered(), j[0], j[1]), null)));
    if (part.some((x) => x === null)) { return S.team ? null : (S.team = { err: true }); }
    part.forEach((p) => p.forEach((l) => out.push([l.args.user, l.args.sponsor])));
  }
  cache.regs = cache.regs.concat(out); cache.last = head;
  try { localStorage.setItem(key, JSON.stringify(cache)); } catch (e) {}
  const kids = {};
  cache.regs.forEach(([u, s]) => { (kids[s] = kids[s] || []).push(u); });
  const me = S.account;
  const direct = kids[me] || [];
  let total = 0; const seen = new Set([me]); const q = [me];
  while (q.length) { const x = q.shift(); (kids[x] || []).forEach((c) => { if (!seen.has(c)) { seen.add(c); total++; q.push(c); } }); }
  const members = await Promise.all(direct.map((u) => safe(R.ledger.members(u), null)));
  S.team = { direct: direct.map((u, i) => ({ u, bought: !!(members[i] && members[i].hasBought) })), total };
  render();
}

// ------------------------------------------------------------------ 渲染
const ICON = {
  home: '<path d="M3 11l9-8 9 8M5 10v10h14V10"/>', buy: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M9 9.5c0-1 1.3-1.7 3-1.7s3 .7 3 1.8-1.3 1.5-3 1.9-3 .8-3 1.9 1.3 1.8 3 1.8 3-.7 3-1.7"/>',
  lp: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.500 6-11 6-11z"/>', team: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.500 2.700-6 6-6s6 2.500 6 6M16 5.500a3 3 0 0 1 0 5.500M18 14.500c2 .8 3 2.700 3 5.500"/>',
  rules: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11"/>' };
function nav() {
  const items = [['home', 'nav_home'], ['buy', 'nav_buy'], ['lp', 'nav_lp'], ['team', 'nav_team'], ['rules', 'nav_rules']];
  return `<nav>${items.map(([k, l]) => `<a data-act="go" data-p="${k}" class="${S.page === k || (k === 'buy' && S.page === 'node') ? 'on' : ''}"><svg viewBox="0 0 24 24">${ICON[k]}</svg>${t(l)}</a>`).join('')}</nav>`;
}
function header() {
  const net = S.account ? `<span class="pill">${short(S.account)}</span>` : '';
  return `<header><img src="logo.png" alt="EVER" class="logo"><span class="word3d" style="font-size:26px;margin-left:8px;flex:1">EVER</span><div class="hr">${net}
    <button class="globe" data-act="langmenu" aria-label="language"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#F5B942" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg></button></div></header>
    <div id="langmenu" class="langmenu" hidden>${LANGS.map(([c, n]) => `<div data-act="lang" data-l="${c}" class="${c === S.lang ? 'sel' : ''}">${n}</div>`).join('')}</div>`;
}
function connectCard() {
  if (!configured) return `<div class="card"><div class="warn">${t('not_ready')}</div></div>`;
  return `<div class="card center"><button class="btn gold big" data-act="connect" ${S.connecting ? 'disabled' : ''}>${S.connecting ? t('connecting') : t('connect')}</button></div>`;
}
function bar(pct, col) { return `<div class="bar"><div style="width:${Math.max(0, Math.min(100, pct))}%;background:${col || '#F5B942'}"></div></div>`; }

function landing() {
  const f = [['◎', 'f1h', 'f1p'], ['◆', 'f2h', 'f2p'], ['★', 'f3h', 'f3p'], ['▲', 'f4h', 'f4p']];
  return `<div class="hero-top"><img src="logo.png" alt="EVER"><div class="word3d">EVER</div><div class="tag">${t('hero_tag')}</div></div>`
    + f.map(([ic, h, p]) => `<div class="card"><div class="feat"><div class="ic">${ic}</div><div><b>${t(h)}</b><p>${t(p)}</p></div></div></div>`).join('') + connectCard();
}
function histCat(r) {
  const [k, n] = r.k.split(':');
  if (k === 'ledger') return n === 'Invested' ? 'buy' : 'reg';
  if (k === 'entryRef') return 'ref';
  if (k === 'lpm') return 'lp';
  if (k === 'nodes') return 'node';
  if (k === 'dist') return r.a[0] === '0' ? 'lpclaim' : r.a[0] === '2' ? 'nodeclaim' : 'holdclaim';
  if (k === 'bonus') return 'bonus';
  if (k === 'order') return n === 'Bought' ? 'daily' : 'sell';
  return '';
}
function histBlock(titleKey, cats) {
  const h = S.hist;
  const rows = h ? h.rows.filter((r) => cats.includes(histCat(r))).map((r) => ({ r, tx: histText(r) })).filter((x) => x.tx) : [];
  const open = S.hOpen[titleKey], lim = open ? 200 : 5;
  const row = ({ r, tx }) => `<div class="hrow"><span style="flex:1">${esc(tx)}<div class="xs muted">${h.ts[r.b] ? new Date(h.ts[r.b] * 1000).toLocaleString(LOCALES[S.lang] || 'en-US') : '#' + r.b}</div></span><a target="_blank" rel="noopener" href="${NET.explorer}/tx/${esc(r.tx)}">${t('view')}</a></div>`;
  return `<div class="card"><div class="row"><div class="h3">${t(titleKey)}</div><span class="tab sm-t" data-act="histrefresh">${t('h_refresh')}</span></div>
    ${S.histLoading && !rows.length ? `<div class="muted center sm">${t('loading')}</div>` : rows.length ? rows.slice(0, lim).map(row).join('') : `<div class="muted center sm">${t('no_history')}</div>`}
    ${rows.length > 5 ? `<div class="center" style="text-align:center"><span class="tab sm-t" data-act="histmore" data-v="${titleKey}">${open ? t('h_less') : t('h_more', { n: rows.length })}</span></div>` : ''}</div>`;
}
function pageHome() {
  if (!S.account) return landing();
  const d = S.d; if (!S.ready || !d.m) return `<div class="card center muted">${t('loading')}</div>`;
  const m = d.m; let h = '';
  if (!m.registered) h += `<div class="card"><div class="muted sm">${t('register_hint')}</div><button class="btn dark" data-act="register" style="margin-top:10px">${t('register_btn')}</button></div>`;
  const cap = m.invested * 2n;
  const pct = cap > 0n ? Number((m.income * 10000n) / cap) / 100 : 0;
  h += `<div class="card"><div class="row muted sm"><span>${t('quota_title')}</span><span>${t('round', { n: m.round })}</span></div>
    <div class="big-n">${num(m.income)} <small>/ ${num(cap)} U</small></div>${bar(pct)}
    <div class="row sm"><span class="muted">${t('invested', { x: num(m.invested) })}</span><span class="teal">${t('remain', { x: num(cap > m.income ? cap - m.income : 0n) })}</span></div></div>`;
  if (d.nodes > 0n) {
    const ncap = d.nodes * 200n * E18;
    h += `<div class="card"><div class="row muted sm"><span>${t('node_quota', { n: d.nodes })}</span><span>${t('dividend')}</span></div>
      <div class="big-n m">${num(d.nodeEarned)} <small>/ ${num(ncap)} U</small></div>${bar(ncap > 0n ? Number((d.nodeEarned * 10000n) / ncap) / 100 : 0, '#5EEAD4')}</div>`;
  }
  const manual = S.mode === 'manual';
  const live = (d.orders || []).filter((o) => !o.settled).reverse();
  const totInv = live.reduce((x, o) => x + o.size, 0n), totEver = live.reduce((x, o) => x + o.tracked, 0n);
  h += `<div class="row" style="margin-top:4px"><div class="h2">${t('my_orders')}</div><span class="row g8" style="gap:8px"><span class="chip">${manual ? t('daily_manual') : t('daily_auto')}</span></span></div>`;
  if (!live.length) h += `<div class="card muted center">${t('no_orders')}</div>`;
  else {
    h += `<div class="card hero"><div class="row muted sm"><span>${t('total_invest')}</span><span>${t('total_ever')}</span></div>
      <div class="row"><span class="big-n m">${num(totInv, 0)} <small>U</small></span><span class="big-n m w">${num(totEver, 0)}</span></div>
      <div class="row xs"><span></span><span class="teal">${d.everUsd ? t('ever_worth', { x: num(d.everUsd(totEver)) }) : ''}</span></div>
      <button class="btn gold big" data-act="sellopen" ${totEver > 0n ? '' : 'disabled'}>${t('sell_all')}</button></div>`;
    if (S.sellOpen) h += sellPanel(totEver);
    if (manual) { const todo = live.filter((o) => !o.closed && !o.boughtToday); h += `<button class="btn dark big" data-act="buytoday" ${todo.length ? '' : 'disabled'}>${t('btn_buy_today')}</button>`; }
    live.forEach((o) => { h += orderCard(o); });
  }
  h += `<div class="card"><div class="h3">${t('my_div')}</div>
    ${divRow(t('lp_div'), d.pLP, d.units > 0n && d.lpVal < 200n * E18)}${divRow(t('hold_div'), d.pHold, false)}${divRow(t('node_div'), d.pNode, false)}
    <div class="row"><span class="muted">${t('bonus_last')}</span><span class="teal">${num(d.bonusTotal || 0n)} U</span></div>
    <button class="btn dark" data-act="claimall" style="margin-top:6px">${t('claim_all')}</button></div>`;
  if (CHAIN_ID === 97) { const zh = S.lang === 'zh' || S.lang === 'tw'; h += `<div class="card"><div class="h3">${zh ? '测试币（仅测试网）' : 'Test tokens (testnet only)'}</div><div class="xs muted">${zh ? '领 10,000 测试 USDT 和 10,000 测试 VAULT。测试 BNB 要去水龙头领。' : 'Get 10,000 test USDT and VAULT. Test BNB comes from a faucet.'}</div><button class="btn dark" data-act="faucet">${zh ? '领取测试币' : 'Get test tokens'}</button></div>`; }
  h += histBlock('hs_daily', ['daily']) + histBlock('hs_sell', ['sell']) + histBlock('hs_claim', ['lpclaim', 'holdclaim', 'nodeclaim', 'bonus']);
  return h;
}
function divRow(label, amt, warn) {
  return `<div class="row"><span class="muted">${label}</span><span>${num(amt, 4)} VAULT${warn ? `<div class="xs muted">${t('need200')}</div>` : ''}</span></div>`;
}
function orderCard(o) {
  return `<div class="card"><div class="row"><b>${t('order_n', { n: o.n, x: num(o.size, 0) })}</b><span class="teal">${t('days_bought', { d: o.days })}</span></div>
    ${bar((o.days / 365) * 100)}
    <div class="row sm muted"><span>${t('holding', { x: num(o.tracked, 0) })}${S.d.everUsd ? ' ≈ ' + num(S.d.everUsd(o.tracked)) + ' U' : ''}</span><span>${o.closed ? t('order_done') : o.boughtToday ? t('today_done') : t('today_pending')}</span></div></div>`;
}
function sellPanel(total) {
  return `<div class="card gold-b" id="sellpanel"><div class="h3">${t('sell_all')}</div>
    <div class="row g8"><span class="tab ${S.sellUsdt ? 'on' : ''}" data-act="sellto" data-v="1">${t('to_usdt')}</span><span class="tab ${S.sellUsdt ? '' : 'on'}" data-act="sellto" data-v="0">${t('to_vault')}</span></div>
    <div class="row g8">${[25, 50, 75, 100].map((p) => `<span class="tab sm-t ${S.sellPct === p ? 'on' : ''}" data-act="sellpct" data-v="${p}">${p}%</span>`).join('')}</div>
    <div class="row"><span class="muted">${t('sell_amount')}</span><span id="sellamt">${num((total * BigInt(S.sellPct)) / 100n, 0)} EVER</span></div>
    <div class="row"><span class="muted">${t('est_out')}</span><span class="teal" id="sellest">…</span></div>
    ${slipRow()}
    <div class="xs muted">${t('sell_note')}</div><div class="xs muted">${t('sell_all_note')}</div>
    <button class="btn gold big" data-act="sellgo">${t('confirm_sell')}</button></div>`;
}
function slipRow() { return ''; }
function pageBuy() {
  const tabs = `<div class="row g8"><span class="tab ${S.page === 'buy' ? 'on' : ''}" data-act="go" data-p="buy">${t('buy_ever')}</span><span class="tab ${S.page === 'node' ? 'on' : ''}" data-act="go" data-p="node">${t('buy_node')}</span></div>`;
  if (!S.account) return tabs + connectCard();
  const d = S.d; if (!S.ready) return tabs + `<div class="card center muted">${t('loading')}</div>`;
  if (S.page === 'node') return tabs + pageNode();
  const amt = parseFloat(S.buyAmt) || 0;
  const fx = (p) => (amt * p) / 100;
  const member = d.m && d.m.registered;
  const ref = getRef();
  const spon = member ? d.sponsor : ref || ZERO;
  const manual = S.mode === 'manual';
  return tabs + `<div class="card"><label class="muted sm" for="amt">${t('amount_usdt')}</label>
    <div class="inp"><input id="amt" inputmode="decimal" placeholder="0" value="${esc(S.buyAmt)}"><span class="muted">USDT</span></div>
    <div class="xs muted">${t('balance', { x: num(d.usdtBal) })}</div>
    <div class="xs warn" id="buylim">${buyLimText()}</div></div>
    <div class="card" id="alloc">${allocHtml(amt)}</div>
    <div class="card"><div class="row"><span class="muted">${t('sponsor')}</span><span>${spon === ZERO ? t('none') : short(spon)}</span></div>${slipRow()}</div>
    <div class="card"><div class="row"><b>${t('mode_title')}</b><span class="${d.botOk ? 'teal' : 'warn'} sm">${d.botOk ? t('bot_ok') : t('bot_down')}</span></div>
      <div class="row g8"><span class="tab ${!manual ? 'on' : ''}" data-act="mode" data-v="auto">${t('auto')}</span><span class="tab ${manual ? 'on' : ''}" data-act="mode" data-v="manual">${t('manual')}</span></div>
      <div class="xs muted">${t('mode_note')}</div></div>
    <div class="xs muted">${t('tax_note')}</div>
    <button class="btn gold big" data-act="buygo">${t('confirm_buy')}</button>` + histBlock('hs_buy', ['buy', 'reg']);
}
function buyLimText() { const a = parseFloat(S.buyAmt) || 0, m = maxBuyU(); return a > m ? t('limit_buy', { x: fmtU(m).toLocaleString(LOCALES[S.lang] || 'en-US') }) : ''; }
function allocHtml(amt) {
  const f = (p) => ((amt * p) / 100).toLocaleString(LOCALES[S.lang] || 'en-US', { maximumFractionDigits: 2 });
  return `<div class="h3">${t('alloc', { x: amt.toLocaleString(LOCALES[S.lang] || 'en-US', { maximumFractionDigits: 2 }) })}</div>
    ${[['a1', 20], ['a2', 20], ['a3', 30], ['a4', 10], ['a5', 20]].map(([k, p]) => `<div class="row"><span>${t(k)}</span><span>${f(p)} U</span></div>`).join('')}`;
}
function pageNode() {
  const d = S.d; const q = Math.max(1, parseInt(S.nodeQty) || 1);
  const ncap = d.nodes * 200n * E18;
  return `<div class="card"><div class="h3">${t('become_node')}</div><div class="muted sm" style="line-height:1.6">${t('node_desc')}</div>
    <div class="row"><span class="muted">${t('qty')}</span><span class="row g8" style="gap:10px"><button class="btn dark sq" data-act="nodeq" data-v="-1">−</button><b id="nq">${q}</b><button class="btn dark sq" data-act="nodeq" data-v="1">+</button></span><span id="nt">${t('total', { x: q * 100 })}</span></div>
    <div class="xs muted">${t('balance', { x: num(d.usdtBal) })}</div>
    <button class="btn gold big" data-act="nodego">${t('confirm_node')}</button></div>
    <div class="card"><div class="h3">${t('my_node', { n: d.nodes })}</div>
    <div class="row"><span class="muted">${t('claimable')}</span><span>${num(d.pNode, 4)} VAULT</span></div>
    <div class="row"><span class="muted">${t('quota')}</span><span>${num(d.nodeEarned)} / ${num(ncap)} U</span></div>
    ${bar(ncap > 0n ? Number((d.nodeEarned * 10000n) / ncap) / 100 : 0, '#5EEAD4')}
    <button class="btn dark" data-act="claimnode" ${d.pNode > 0n ? '' : 'disabled'}>${t('claim_node')}</button></div>
    <div class="xs muted">${t('node_note')}</div>` + histBlock('hs_node', ['node', 'nodeclaim']);
}
function lpEstText() {
  const d = S.d, a = parseFloat(S.lpAmt) || 0; if (!a || !d.spot) return '';
  const u = lpAmtU(), m = maxLpU();
  if (u > m) return t('limit_lp', { x: fmtU(m).toLocaleString(LOCALES[S.lang] || 'en-US') });
  return t('lp_worth', { x: u.toLocaleString(LOCALES[S.lang] || 'en-US', { maximumFractionDigits: 2 }) }) + ' · ' + t('lp_get', { x: (u * (S.lpUseUsdt ? 0.96 : 1)).toLocaleString(LOCALES[S.lang] || 'en-US', { maximumFractionDigits: 2 }) });
}
function pageLp() {
  if (!S.account) return `<div class="h2">${t('lp_title')}</div>` + connectCard();
  const d = S.d; if (!S.ready) return `<div class="card center muted">${t('loading')}</div>`;
  const reg = d.m && d.m.registered;
  let h = `<div class="h2">${t('lp_title')}</div>
  <div class="row g8"><span class="tab ${S.lpTab === 'add' ? 'on' : ''}" data-act="lptab" data-v="add">${t('add')}</span><span class="tab ${S.lpTab === 'rem' ? 'on' : ''}" data-act="lptab" data-v="rem">${t('remove')}</span></div>`;
  if (!reg) h += `<div class="card"><div class="muted sm">${t('register_hint')}</div><button class="btn dark" data-act="register" style="margin-top:10px">${t('register_btn')}</button></div>`;
  if (S.lpTab === 'add') {
    h += `<div class="card"><div class="row g8"><span class="tab ${S.lpUseUsdt ? '' : 'on'}" data-act="lptoken" data-v="0">${t('with_vault')}</span><span class="tab ${S.lpUseUsdt ? 'on' : ''}" data-act="lptoken" data-v="1">${t('with_usdt')}</span></div>
      <label class="muted sm" for="lpamt">${t('lp_amount')}</label>
      <div class="inp"><input id="lpamt" inputmode="decimal" placeholder="0" value="${esc(S.lpAmt)}"><span class="muted">${S.lpUseUsdt ? 'USDT' : 'VAULT'}</span></div>
      <div class="xs muted">${t('balance', { x: num(S.lpUseUsdt ? d.usdtBal : d.vaultBal) }).replace('USDT', S.lpUseUsdt ? 'USDT' : 'VAULT')}</div>
      <div class="xs teal" id="lpest">${lpEstText()}</div>
      <div class="xs muted">${t('lp_add_note')}</div>${slipRow()}
      <button class="btn gold big" data-act="lpadd" ${reg ? '' : 'disabled'}>${t('confirm_add')}</button></div>`;
  } else if (d.units > 0n) {
    h += `<div class="card"><div class="row g8">${[25, 50, 75, 100].map((p) => `<span class="tab sm-t ${S.lpPct === p ? 'on' : ''}" data-act="lppct" data-v="${p}">${p}%</span>`).join('')}</div>
      <div class="row"><span class="muted">${t('remove_pct')}</span><b>${S.lpPct}%</b></div>${slipRow()}
      <div class="xs teal">${t('lp_back', { x: num((d.lpVal * BigInt(S.lpPct) * 93n) / 10000n) })}</div>
      <div class="xs muted">${t('min_note')}</div>
      <button class="btn gold big" data-act="lprem">${t('confirm_remove')}</button></div>`;
  } else h += `<div class="card muted center">${t('no_lp')}</div>`;
  h += `<div class="card"><div class="h3">${t('my_lp')}</div>
    <div class="row"><span class="muted">${t('lp_in')}</span><span>${lpInGet() > 0 ? num(ethers.parseUnits(lpInGet().toFixed(6), 18)) + ' U' : '—'}</span></div>
    <div class="row"><span class="muted">${t('lp_now')}</span><span class="teal">${t('about')} ${num(d.lpVal)} U</span></div>
    <div class="row"><span class="muted">${t('lp_div2')}</span><span>${num(d.pLP, 4)} VAULT</span></div>
    <button class="btn dark" data-act="claimlp" ${d.pLP > 0n ? '' : 'disabled'}>${t('claim_lp')}</button></div>
    <div class="xs muted" style="line-height:1.7">${t('lp_note')}</div>`;
  h += histBlock('hs_lp', ['lp', 'lpclaim']);
  return h;
}
function pageTeam() {
  if (!S.account) return `<div class="h2">${t('team_title')}</div>` + connectCard();
  const d = S.d; if (!S.ready) return `<div class="card center muted">${t('loading')}</div>`;
  const tm = S.team;
  const have = d.refsNow % 3;
  const link = location.origin + location.pathname + '?ref=' + S.account;
  let h = `<div class="h2">${t('team_title')}</div>
    <div class="card"><div class="h3">${t('invite_link')}</div><div class="row g8"><div class="link">${esc(link)}</div><button class="btn dark sm-b" data-act="copy" data-v="${esc(link)}">${t('copy')}</button></div></div>
    <div class="card"><div class="muted sm">${t('my_sponsor')}</div><div class="h3">${d.sponsor && d.sponsor !== ZERO ? esc(short(d.sponsor)) : t('none')}</div></div>
    <div class="row g10"><div class="card flex1"><div class="muted sm">${t('direct_cnt')}</div><div class="big-n m">${tm && tm.direct ? tm.direct.length : '…'} <small>${t('people')}</small></div></div>
    <div class="card flex1"><div class="muted sm">${t('team_cnt')}</div><div class="big-n m">${tm && tm.direct ? tm.total + tm.direct.length : '…'} <small>${t('people')}</small></div></div></div>
    <div class="card"><div class="h3">${t('month_bonus')}</div><div class="muted sm" style="line-height:1.6">${t('bonus_rule')}</div>
    <div class="big-n m">${have} <small>${t('progress', { a: have, b: 3 - have }).replace(/^\d+ \/ 3/, '/ 3')}</small></div>${bar((have / 3) * 100, '#5EEAD4')}
    <div class="xs muted">${Math.floor(d.refsNow / 3)} share</div></div>`;
  if (tm && tm.err) h += `<div class="card muted center sm">${t('loading')}</div>`;
  else if (tm && tm.direct) {
    h += `<div class="card"><div class="h3">${t('direct_list', { n: tm.direct.length })}</div>${tm.direct.map((x) => `<div class="row"><span>${short(x.u)}</span><span class="${x.bought ? 'teal' : 'muted'} sm">${x.bought ? t('bought') : t('registered')}</span></div>`).join('')}</div>`;
  } else h += `<div class="card muted center sm">${t('loading')}</div>`;
  h += histBlock('hs_ref', ['ref']);
  return h;
}
function pageRules() {
  const b = (h, p) => `<div class="card"><div class="h3">${t(h)}</div><div class="muted sm" style="line-height:1.7">${t(p)}</div></div>`;
  return `<div class="h2">${t('rules_title')}</div>${b('r1h', 'r1')}${b('r2h', 'r2')}${b('r3h', 'r3')}${b('r4h', 'r4')}<div class="xs muted" style="line-height:1.7">${t('r5')}</div><div class="xs muted center" style="text-align:center">EVER DApp ${VERSION}</div>`;
}
const VERSION = 'v9';
const HI = {
  ledger: new ethers.Interface(['event Registered(address indexed user,address indexed sponsor)', 'event Invested(address indexed user,uint32 round,uint256 amount,uint256 totalInvested)']),
  entry: new ethers.Interface(['event Bought(address indexed member,address indexed sponsor,uint256 amount,address order,uint256 burned,uint256 toMarketing,uint256 sponsorPaid,uint256 toBonus)']),
  order: new ethers.Interface(['event Bought(uint256 daysCovered,uint256 usdtSpent,uint256 everGot)', 'event Sold(uint256 everSold,bool toUsdt,uint256 gotValueUsdt,uint256 paidToMember)', 'event Settled(uint256 everBurned,uint256 usdtToPlatform)']),
  lpm: new ethers.Interface(['event LiquidityAdded(address indexed member,uint256 vaultIn,uint256 units)', 'event LiquidityRemoved(address indexed member,uint256 units,uint256 vaultOut)']),
  nodes: new ethers.Interface(['event NodeBought(address indexed buyer,uint256 count,uint256 paid)']),
  dist: new ethers.Interface(['event Claimed(uint8 indexed book,address indexed user,uint256 paid,uint256 toPlatform)']),
  bonus: new ethers.Interface(['event Claimed(uint256 indexed month,address indexed member,uint256 paid,uint256 toPlatform)']),
};
const pad = (a) => ethers.zeroPadValue(a, 32);
async function loadHistory(force) {
  if (!configured || !S.account) return;
  S.histLoading = true; render();
  const me = S.account, key = 'ever_hist2_' + CHAIN_ID + '_' + A.ledger + '_' + me;
  let cache = { last: NET.startBlock - 1, rows: [] };
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && c.rows && !force) cache = c; } catch (e) {}
  try {
    const head = await rp.getBlockNumber(), STEP = 4000, orders = (S.d.orders || []).map((o) => o.addr);
    const mt = pad(me), rows = [];
    const ev = (i, n) => i.getEvent(n).topicHash;
    const jobs = [];
    for (let f = cache.last + 1; f <= head; f += STEP) jobs.push([f, Math.min(head, f + STEP - 1)]);
    for (let j = 0; j < jobs.length; j += 3) {
      await Promise.all(jobs.slice(j, j + 3).map(async ([f, to]) => {
        const q = (address, topics, iface, kind) => rp.getLogs({ address, topics, fromBlock: f, toBlock: to }).then((ls) => ls.forEach((l) => { try { const p = iface.parseLog(l); rows.push({ b: l.blockNumber, i: l.index, tx: l.transactionHash, k: kind + ':' + p.name, a: p.args.map((x) => (typeof x === 'bigint' ? x.toString() : String(x))) }); } catch (e) {} }));
        const jobsQ = [
          q(A.ledger, [ev(HI.ledger, 'Registered'), mt], HI.ledger, 'ledger'),
          q(A.ledger, [ev(HI.ledger, 'Invested'), mt], HI.ledger, 'ledger'),
          q(A.entry, [ev(HI.entry, 'Bought'), null, mt], HI.entry, 'entryRef'),
          q(A.lpm, [[ev(HI.lpm, 'LiquidityAdded'), ev(HI.lpm, 'LiquidityRemoved')], mt], HI.lpm, 'lpm'),
          q(A.nodes, [ev(HI.nodes, 'NodeBought'), mt], HI.nodes, 'nodes'),
          q(A.dist, [ev(HI.dist, 'Claimed'), null, mt], HI.dist, 'dist'),
          q(A.bonus, [ev(HI.bonus, 'Claimed'), null, mt], HI.bonus, 'bonus'),
        ];
        if (orders.length) jobsQ.push(q(orders, [[ev(HI.order, 'Bought'), ev(HI.order, 'Sold'), ev(HI.order, 'Settled')]], HI.order, 'order'));
        await Promise.all(jobsQ);
      }));
    }
    cache.rows = cache.rows.concat(rows); cache.last = head;
    const seen = new Set(); cache.rows = cache.rows.filter((r) => { const k = r.tx + ':' + r.i; if (seen.has(k)) return false; seen.add(k); return true; });
    cache.rows.sort((x, y) => y.b - x.b || y.i - x.i);
    try { localStorage.setItem(key, JSON.stringify(cache)); } catch (e) {}
    // 时间
    const tsKey = 'ever_ts_' + CHAIN_ID; let tsMap = {}; try { tsMap = JSON.parse(localStorage.getItem(tsKey) || '{}'); } catch (e) {}
    const need = [...new Set(cache.rows.slice(0, 80).map((r) => r.b))].filter((b) => !tsMap[b]);
    await Promise.all(need.map(async (b) => { const bl = await safe(rp.getBlock(b), null); if (bl) tsMap[b] = bl.timestamp; }));
    try { localStorage.setItem(tsKey, JSON.stringify(tsMap)); } catch (e) {}
    S.hist = { rows: cache.rows, ts: tsMap };
  } catch (e) { S.hist = S.hist || { rows: [], ts: {}, err: true }; }
  S.histLoading = false; render();
}
function histText(r) {
  const [kind, name] = r.k.split(':'), a = r.a, n = (i, dp) => num(BigInt(a[i]), dp);
  if (kind === 'ledger' && name === 'Registered') return t('h_register');
  if (kind === 'ledger') return t('h_invest', { a: n(2) });
  if (kind === 'entryRef') return BigInt(a[6]) > 0n ? t('h_reward', { a: n(6) }) : null;
  if (kind === 'lpm' && name === 'LiquidityAdded') return t('h_lp_add', { a: n(1) });
  if (kind === 'lpm') return t('h_lp_rm', { a: n(2) });
  if (kind === 'nodes') return t('h_node', { a: a[1], b: n(2) });
  if (kind === 'dist') return t('h_claim' + a[0], { a: n(2, 4) });
  if (kind === 'bonus') return t('h_bonus', { a: n(2) });
  if (kind === 'order' && name === 'Bought') return t('h_daily', { a: n(1, 3), b: n(2, 0) });
  if (kind === 'order' && name === 'Sold') return t('h_sold', { a: n(0, 0), b: n(3, a[1] === 'true' ? 2 : 4), c: a[1] === 'true' ? 'U' : 'VAULT' });
  if (kind === 'order') return t('h_settled', { a: n(0, 0) });
  return null;
}
function histModalHtml() {
  if (!S.histOpen) return '';
  const h = S.hist, rows = h ? h.rows.map((r) => ({ r, tx: histText(r) })).filter((x) => x.tx).slice(0, 150) : [];
  return `<div class="modal"><div class="sheet" style="text-align:left;max-height:85vh;overflow:auto"><div class="row"><div class="h3">${t('history')}</div><span class="row g8" style="gap:8px"><span class="tab sm-t" data-act="histrefresh">${t('h_refresh')}</span><span class="tab sm-t" data-act="hist">✕</span></span></div>
    <div class="xs muted">${t('h_note')}</div>
    ${S.histLoading && !rows.length ? `<div class="muted center sm">${t('loading')}</div>` : rows.length ? rows.map(({ r, tx }) => `<div class="row sm" style="border-bottom:1px solid var(--bd);padding:9px 0;align-items:flex-start"><span style="flex:1">${esc(tx)}<div class="xs muted">${h.ts[r.b] ? new Date(h.ts[r.b] * 1000).toLocaleString(LOCALES[S.lang] || 'en-US') : '#' + r.b}</div></span><a class="teal xs" style="text-decoration:underline;margin-left:10px" target="_blank" rel="noopener" href="${NET.explorer}/tx/${esc(r.tx)}">${t('view')}</a></div>`).join('') : `<div class="muted center sm">${t('no_history')}</div>`}</div></div>`;
}
function bonusModalHtml() {
  const b = S.bonusModal; if (!b) return '';
  return `<div class="modal"><div class="sheet"><div class="h3">${t('bonus_title')}</div>
    <div class="big-n">${num(b.amount)} <small>USDT</small></div><div class="muted sm">${t('bonus_detail', { s: b.shares })}</div>
    <button class="btn gold big" data-act="bonusclaim" data-m="${b.month}">${t('claim')}</button><button class="btn dark" data-act="bonuslater" style="margin-top:8px">${t('later')}</button></div></div>`;
}
function render() {
  const app = $('#app'); if (!app) return;
  const ae = document.activeElement; const keep = ae && ae.id ? { id: ae.id, s: ae.selectionStart } : null;
  let body = '';
  const wrongChain = S.account && S.chainOk === false;
  if (S.page === 'home') body = pageHome();
  else if (S.page === 'buy' || S.page === 'node') body = pageBuy();
  else if (S.page === 'lp') body = pageLp();
  else if (S.page === 'team') body = pageTeam();
  else body = pageRules();
  app.innerHTML = header() + `<main>${body}</main>` + nav() + bonusModalHtml() + '<div id="toasts"></div>';
  drawToasts();
  if (keep) { const el = document.getElementById(keep.id); if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.s); } catch (e) {} } }
  if (S.sellOpen) estSell();
}

// ------------------------------------------------------------------ 估算
function getRef() {
  let r = null; try { r = localStorage.getItem('ever_ref'); } catch (e) {}
  if (r && ethers.isAddress(r) && (!S.account || r.toLowerCase() !== S.account.toLowerCase())) return ethers.getAddress(r);
  return null;
}
async function amountsOut(amountIn, path) {
  try { const r = await R.router.getAmountsOut(amountIn, path); return r[r.length - 1]; } catch (e) { return null; }
}
const pctMul = (x, f) => (x * BigInt(Math.floor(f * 10000))) / 10000n;
async function sellMinOut(amount, toUsdt) {
  const inAfterTax = (amount * 95n) / 100n;
  const est = await amountsOut(inAfterTax, toUsdt ? [A.ever, A.vault, A.wbnb, A.usdt] : [A.ever, A.vault]);
  if (est === null) return { est: null, min: 1n };
  const min = pctMul(est, NET.sellAdj * (1 - S.slip / 100));
  return { est, min: min > 0n ? min : 1n };
}
let sellTimer;
const liveOrders = () => (S.d.orders || []).filter((o) => !o.settled);
function estSell() {
  clearTimeout(sellTimer);
  sellTimer = setTimeout(async () => {
    const tot = liveOrders().reduce((x, o) => x + o.tracked, 0n);
    const amt = (tot * BigInt(S.sellPct)) / 100n;
    const r = await sellMinOut(amt, S.sellUsdt);
    const el = $('#sellest'); if (el) el.textContent = r.est === null ? '—' : t('about') + ' ' + num(pctMul(r.est, NET.sellAdj), S.sellUsdt ? 2 : 4) + (S.sellUsdt ? ' U' : ' VAULT');
  }, 150);
}

// ------------------------------------------------------------------ 操作
async function doRegister() {
  if (!(await runTx(() => W.entry.register(getRef() || ZERO), 'Register'))) return;
  await refresh();
}
async function doBuy() {
  let amt; try { amt = ethers.parseUnits(String(S.buyAmt || '0'), 18); } catch (e) { return toast(t('bad_amount'), 'err'); }
  if (amt < 50n * E18) return toast(t('min_buy_err'), 'err');
  if (amt > S.d.usdtBal) return toast(t('no_balance'), 'err');
  if (parseFloat(S.buyAmt) > maxBuyU()) return toast(buyLimText(), 'err', 7000);
  if (!(await ensureAllowance(R.usdt, A.entry, amt))) return;
  await ensureFresh();
  const est = await amountsOut((amt * 50n) / 100n, [A.usdt, A.wbnb, A.vault, A.ever]);
  const minEver = est === null ? 1n : pctMul(est, NET.buyAdj * (1 - S.slip / 100) * 0.95);
  const member = S.d.m && S.d.m.registered;
  const sponsor = member ? ZERO : getRef() || ZERO;
  if (await runTx(() => W.entry.buy(sponsor, amt, minEver, dl()), 'Buy EVER ' + num(amt) + ' U')) { await refresh(); }
}
async function doBuyToday() {
  await ensureFresh();
  for (const o of liveOrders().filter((x) => !x.closed && !x.boughtToday)) {
    if (!(await runTx(() => orderW(o.addr).buyToday(), 'Buy today #' + o.n))) break;
  }
  await refresh();
}
async function doSell() {
  await ensureFresh();
  const tok = S.sellUsdt ? R.usdt : R.vault, b0 = await safe(tok.balanceOf(S.account), 0n);
  for (const o of liveOrders().filter((x) => x.tracked > 0n)) {
    const amt = (o.tracked * BigInt(S.sellPct)) / 100n; if (amt <= 0n) continue;
    const r = await sellMinOut(amt, S.sellUsdt);
    if (!(await runTx(() => orderW(o.addr).sell(amt, S.sellUsdt, r.min, dl()), 'Sell #' + o.n + ' ' + num(amt, 0) + ' EVER'))) break;
  }
  const b1 = await safe(tok.balanceOf(S.account), 0n);
  if (b1 > b0) toast(t('got_' + (S.sellUsdt ? 'u' : 'vault'), { a: num(b1 - b0, S.sellUsdt ? 2 : 4) }), 'ok', 9000);
  S.sellOpen = false; await refresh();
}
async function doNode() {
  const q = BigInt(Math.max(1, parseInt(S.nodeQty) || 1));
  const cost = q * 100n * E18;
  if (cost > S.d.usdtBal) return toast(t('no_balance'), 'err');
  if (!(await ensureAllowance(R.usdt, A.nodes, cost))) return;
  if (await runTx(() => W.nodes.buy(q), 'NODE x' + q)) await refresh();
}
async function doClaimAll() {
  const d = S.d; let any = false;
  if (d.pLP > 0n && (await runTx(() => W.dist.claimLP(), 'Claim LP'))) any = true;
  if (d.pHold > 0n && (await runTx(() => W.dist.claimHold(), 'Claim hold'))) any = true;
  if (d.pNode > 0n && (await runTx(() => W.dist.claimNode(), 'Claim NODE'))) any = true;
  for (const b of d.bonusMonths || []) if (await runTx(() => W.bonus.claim(b.month), 'Claim bonus')) any = true;
  if (!any) toast(t('nothing'), 'info');
  await refresh();
}
// 和合约 LPManager 同一套算法：先算能拿到多少 VAULT，再用二分法分出一半去买 EVER，最后算铸出多少 LP。
// 小池子价格冲击很大，不能用「按比例估」。
const pcOut = (i, rI, rO) => { if (i <= 0n || rI <= 0n || rO <= 0n) return 0n; const f = i * 9975n; return (f * rO) / (rI * 10000n + f); };
async function lpEstUnits(amt, useUsdt) {
  const [res, t0, ts] = await Promise.all([R.pair.getReserves(), R.pair.token0(), R.pair.totalSupply()]);
  const v0 = t0.toLowerCase() === A.vault.toLowerCase();
  const rV = v0 ? res[0] : res[1], rE = v0 ? res[1] : res[0];
  let v = amt;
  if (useUsdt) { const o = await amountsOut(amt, [A.usdt, A.wbnb, A.vault]); if (o === null) return 1n; v = (o * 96n) / 100n; }
  let lo = 0n, hi = v;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2n, midIn = (mid * 96n) / 100n, e = pcOut(midIn, rV, rE), rest = ((v - mid) * 96n) / 100n;
    if (rest * (rE - e) > e * (rV + midIn)) lo = mid; else hi = mid;
  }
  const sp = (lo + hi) / 2n, rV2 = rV + (sp * 96n) / 100n, rest = ((v - sp) * 96n) / 100n;
  return (ts * rest) / rV2;
}
async function doLpAdd() {
  let amt; try { amt = ethers.parseUnits(String(S.lpAmt || '0'), 18); } catch (e) { return toast(t('bad_amount'), 'err'); }
  if (amt <= 0n) return toast(t('bad_amount'), 'err');
  const tok = S.lpUseUsdt ? R.usdt : R.vault;
  if (amt > (S.lpUseUsdt ? S.d.usdtBal : S.d.vaultBal)) return toast(t('no_balance'), 'err');
  if (lpAmtU() > maxLpU()) return toast(lpEstText(), 'err', 7000);
  if (!(await ensureAllowance(tok, A.lpm, amt))) return;
  await ensureFresh();
  let minUnits = 1n;
  try { minUnits = pctMul(await lpEstUnits(amt, S.lpUseUsdt), 0.8 * (1 - S.slip / 100)); if (minUnits < 1n) minUnits = 1n; } catch (e) {}
  if (await runTx(() => W.lpm.add(amt, S.lpUseUsdt, minUnits, dl()), 'LP add ' + num(amt) + (S.lpUseUsdt ? ' USDT' : ' VAULT'))) {
    const uAmt = Number(ethers.formatUnits(S.lpUseUsdt ? amt : (amt * (S.d.spot || 0n)) / E18, 18)); lpInSet(lpInGet() + uAmt); await refresh();
  }
}
async function doLpRemove() {
  const d = S.d; const u = (d.units * BigInt(S.lpPct)) / 100n; if (u <= 0n) return;
  await ensureFresh();
  let min = 1n;
  try {
    const [res, t0, ts] = await Promise.all([R.pair.getReserves(), R.pair.token0(), R.pair.totalSupply()]);
    const vIs0 = t0.toLowerCase() === A.vault.toLowerCase();
    const rV = vIs0 ? res[0] : res[1], rE = vIs0 ? res[1] : res[0];
    const vPart = (rV * u) / ts, ePart = (rE * u) / ts;
    const sold = await amountsOut((ePart * 95n) / 100n, [A.ever, A.vault]);
    const est = vPart + (sold || 0n);
    min = pctMul(est, NET.removeAdj * (1 - S.slip / 100)); if (min < 1n) min = 1n;
  } catch (e) {}
  const vb = await safe(R.vault.balanceOf(S.account), 0n);
  if (await runTx(() => W.lpm.remove(u, min, dl()), 'LP remove ' + S.lpPct + '%')) {
    const va = await safe(R.vault.balanceOf(S.account), 0n); if (va > vb) toast(t('got_vault', { a: num(va - vb) }), 'ok', 9000); lpInSet(lpInGet() * (1 - S.lpPct / 100)); await refresh(); }
}
function maybeBonusModal() {
  if (S.bonusShown || !S.d.bonusMonths || !S.d.bonusMonths.length || S.page === 'rules') return;
  S.bonusShown = true; S.bonusModal = S.d.bonusMonths[0]; render();
}

// ------------------------------------------------------------------ 事件
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  const menu = $('#langmenu');
  if (!el) { if (menu && !menu.hidden && !ev.target.closest('.langmenu')) menu.hidden = true; return; }
  const a = el.dataset.act, v = el.dataset.v;
  if (a === 'langmenu') { menu.hidden = !menu.hidden; return; }
  if (a === 'lang') { const v = el.dataset.l; S.lang = v; try { localStorage.setItem('ever_lang', v); } catch (e) {} document.documentElement.lang = LOCALES[v]; render(); return; }
  if (a === 'go') { S.page = el.dataset.p; S.sellOpen = false; location.hash = '#' + S.page; render(); window.scrollTo(0, 0); if (S.page === 'team' && S.account && !S.team) loadTeam(); return; }
  if (a === 'connect') return connect();
  if (a === 'copy') { try { await navigator.clipboard.writeText(el.dataset.v); } catch (e) {} toast(t('copied'), 'ok', 1500); return; }
  if (a === 'faucet') {
    const mk = (ad) => wrapW(new ethers.Contract(ad, ['function mint(address,uint256)'], S.signer));
    if (await runTx(() => mk(A.usdt).mint(S.account, 10000n * E18), 'Faucet USDT')) { await runTx(() => mk(A.vault).mint(S.account, 10000n * E18), 'Faucet VAULT'); await refresh(); }
    return;
  }
  if (a === 'register') return doRegister();
  if (a === 'buytoday') return doBuyToday();
  if (a === 'sellopen') { S.sellOpen = !S.sellOpen; S.sellPct = 100; render(); return; }
  if (a === 'hist') { S.histOpen = !S.histOpen; render(); if (S.histOpen && !S.hist) loadHistory(); return; }
  if (a === 'histrefresh') { loadHistory(true); return; }
  if (a === 'histmore') { S.hOpen[el.dataset.v] = !S.hOpen[el.dataset.v]; render(); return; }
  if (a === 'sellto') { S.sellUsdt = v === '1'; render(); return; }
  if (a === 'sellpct') { S.sellPct = +v; render(); return; }
  if (a === 'sellgo') return doSell();
  if (a === 'slip') { S.slip = +v; render(); return; }
  if (a === 'mode') { S.mode = v; try { localStorage.setItem('ever_mode', v); } catch (e) {} render(); return; }
  if (a === 'buygo') return doBuy();
  if (a === 'nodeq') { S.nodeQty = Math.max(1, (parseInt(S.nodeQty) || 1) + +v); render(); return; }
  if (a === 'nodego') return doNode();
  if (a === 'claimnode') { if (await runTx(() => W.dist.claimNode(), 'Claim NODE')) await refresh(); return; }
  if (a === 'claimlp') { if (await runTx(() => W.dist.claimLP(), 'Claim LP')) await refresh(); return; }
  if (a === 'claimall') return doClaimAll();
  if (a === 'lptab') { S.lpTab = v; render(); return; }
  if (a === 'lptoken') { S.lpUseUsdt = v === '1'; render(); return; }
  if (a === 'lppct') { S.lpPct = +v; render(); return; }
  if (a === 'lpadd') return doLpAdd();
  if (a === 'lprem') return doLpRemove();
  if (a === 'bonusclaim') { S.bonusModal = null; render(); if (await runTx(() => W.bonus.claim(+el.dataset.m), 'Claim bonus')) await refresh(); return; }
  if (a === 'bonuslater') { S.bonusModal = null; render(); return; }
});
document.addEventListener('input', (ev) => {
  const id = ev.target.id;
  if (id === 'amt') { S.buyAmt = ev.target.value; const al = $('#alloc'); if (al) al.innerHTML = allocHtml(parseFloat(S.buyAmt) || 0); const bl = $('#buylim'); if (bl) bl.textContent = buyLimText(); }
  else if (id === 'lpamt') { S.lpAmt = ev.target.value; const e2 = $('#lpest'); if (e2) e2.textContent = lpEstText(); }
});

// ------------------------------------------------------------------ 启动
async function boot() {
  S.lang = detectLang(); document.documentElement.lang = LOCALES[S.lang];
  const q = new URLSearchParams(location.search).get('ref');
  if (q && ethers.isAddress(q)) { try { localStorage.setItem('ever_ref', ethers.getAddress(q)); } catch (e) {} }
  const h = (location.hash || '').replace('#', '');
  if (['home', 'buy', 'node', 'lp', 'team', 'rules'].includes(h)) S.page = h;
  initContracts();
  render();
  hookWallet();
  await loadPublic().catch(() => {});
  render();
  await tryRestore();
  if (S.page === 'team' && S.account) loadTeam();
  setInterval(() => { if (S.account && !document.hidden) refresh(); }, 30000);
  window.__ever = { S, refresh, loadTeam };
}
window.addEventListener('DOMContentLoaded', boot);
})();
