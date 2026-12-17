// EVER 机器人：每天替订单合约叫 buyToday()，另外做几件日常维护。
// 它只有 BNB 付 gas，没有任何资金权限：买多少、给谁，合约里写死，叫的人动不了钱。
//
// 设计：
//  - 一次只发一笔交易、等它确认再发下一笔 => 不会撞 nonce。
//  - 订单排成队，一个一个买，每个之间隔 INTERVAL_MS（默认 3 秒） => 买入分散在一天里，不会挤在一起。
//  - 每个马来西亚时间 0 点换日时，把队列重新打乱，顺序每天不一样。
//  - 一天之内买到都算当天的；漏了的天数，合约会自己补（一次最多补 3 天，机器人再叫几次）。
//  - 另外：每 5 分钟 observe() 报价快照；distribute() 税分发（间隔至少 1 小时，有税就分）；月底 settle() 活跃奖金；
//    会员出局后 settleMany() 处理他的订单。
//  - 可选 PRIVATE_RPC_URL：用私密通道广播（减少被抢跑），读数据仍用 RPC_URL。
//
// 用法：  cp .env.example .env  填好以后  node bot.js
// 私钥只放在 .env 里，不要发给任何人。
const fs = require('fs');
const { ethers } = require('ethers');
try { require('dotenv').config(); } catch (e) {}

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const need = (k) => { const v = env(k); if (!v) { console.error(`缺少环境变量 ${k}`); process.exit(1); } return v; };

const RPC_URL = need('RPC_URL');
const PRIVATE_RPC_URL = env('PRIVATE_RPC_URL');
const PRIVATE_KEY = need('PRIVATE_KEY');
const A = {
  factory: need('FACTORY'), ledger: need('LEDGER'), dist: need('DIST'),
  guard: need('GUARD'), bonus: need('BONUS'), ever: need('EVER'),
};
const START_BLOCK = parseInt(env('START_BLOCK', '0'), 10);
const INTERVAL_MS = parseInt(env('INTERVAL_MS', '3000'), 10);   // 两笔交易之间隔多久
const IDLE_MS = parseInt(env('IDLE_MS', '2000'), 10);           // 队列空了，等多久再看
const STATE_FILE = env('STATE_FILE', 'state.json');
const LOG_CHUNK = parseInt(env('LOG_CHUNK', '9000'), 10);       // 每次查多少个区块的日志
const MIN_BNB = ethers.parseEther(env('MIN_BNB', '0.02'));

const provider = new ethers.JsonRpcProvider(RPC_URL);
const sendProvider = PRIVATE_RPC_URL ? new ethers.JsonRpcProvider(PRIVATE_RPC_URL) : null;
const wallet = new ethers.Wallet(PRIVATE_KEY, provider);

const factory = new ethers.Contract(A.factory, [
  'event OrderCreated(address indexed member, address indexed order, uint32 round, uint256 budget)',
  'function settleMany(address member, uint256 from, uint256 to)',
  'function orderCount(address) view returns (uint256)',
  'function totalOrders() view returns (uint256)', 'function allOrders(uint256) view returns (address)',
  'function unsettled(address) view returns (uint256)',
], wallet);
const ledger = new ethers.Contract(A.ledger, [
  'event Exited(address indexed user, uint32 round)',
  'function orderLive(address,uint32) view returns (bool)',
], wallet);
const guard = new ethers.Contract(A.guard, ['function observe()', 'function s1() view returns (uint256 c1, uint256 c2, uint32 t32, uint256 t)'], wallet);
const dist = new ethers.Contract(A.dist, ['function distribute()', 'function lastDist() view returns (uint256)'], wallet);
const bonus = new ethers.Contract(A.bonus, ['function settle()', 'function nextToSettle() view returns (uint256)', 'function currentMonth() view returns (uint256)'], wallet);
const ever = new ethers.Contract(A.ever, ['function balanceOf(address) view returns (uint256)'], provider);
const orderAbi = [
  'function buyToday()', 'function daysDone() view returns (uint32)', 'function startDay() view returns (uint32)',
  'function settled() view returns (bool)', 'function member() view returns (address)', 'function round() view returns (uint32)',
];

// ------------------------------------------------------------------ 状态
let state = { lastBlock: START_BLOCK > 0 ? START_BLOCK - 1 : 0, orders: {}, exitQueue: [] };
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) {}
if (!Array.isArray(state.exitQueue)) state.exitQueue = []; // 出局会员队列存在 state 里，重启不丢
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

let queue = [];            // 今天还要处理的订单
let queueDay = -1;
const retry = new Map();   // 订单 => 失败次数
const exitTries = new Map(); // 出局会员 => 失败次数
const nextTry = {};          // 日常维护每一项的「最早下次再试」时间，失败后退避，不挡住别的任务
const backoff = (name, nowTs, sec) => { nextTry[name] = nowTs + sec; };
const ready = (name, nowTs) => !(nextTry[name] > nowTs);

// ------------------------------------------------------------------ 发交易（一次一笔）
async function send(contract, method, args = []) {
  const data = contract.interface.encodeFunctionData(method, args);
  const tx = await wallet.populateTransaction({ to: contract.target, data });
  tx.nonce = await provider.getTransactionCount(wallet.address, 'pending');
  if (env('GAS_PRICE_GWEI')) { tx.gasPrice = ethers.parseUnits(env('GAS_PRICE_GWEI'), 'gwei'); delete tx.maxFeePerGas; delete tx.maxPriorityFeePerGas; tx.type = 0; }
  const signed = await wallet.signTransaction(tx);
  const p = sendProvider || provider;
  const resp = await p.broadcastTransaction(signed);
  const rc = await provider.waitForTransaction(resp.hash, 1, 120_000);
  if (!rc || rc.status !== 1) throw new Error(`交易失败 ${resp.hash}`);
  return rc;
}

// ------------------------------------------------------------------ 发现订单
let useIndex = null; // 新版合约有订单清单，直接按编号读，不用翻区块日志（又快又省请求）
async function discoverByIndex() {
  const total = Number(await factory.totalOrders());
  let i = state.nextIdx || 0;
  for (; i < total; i++) {
    const addr = (await factory.allOrders(i)).toLowerCase();
    if (!state.orders[addr]) {
      const o = new ethers.Contract(addr, orderAbi, provider);
      const [m, r] = await Promise.all([o.member(), o.round()]);
      state.orders[addr] = { member: m, round: Number(r), done: false };
    }
    state.nextIdx = i + 1;
  }
  save();
}
async function discover() {
  if (useIndex === null) { try { await factory.totalOrders(); useIndex = true; log('用订单清单读取订单（不查区块日志）'); } catch (e) { useIndex = false; log('旧版合约，用区块日志找订单'); } }
  if (useIndex) return discoverByIndex();
  const latest = await provider.getBlockNumber();
  let from = state.lastBlock + 1;
  while (from <= latest) {
    const to = Math.min(from + LOG_CHUNK - 1, latest);
    const created = await factory.queryFilter(factory.filters.OrderCreated(), from, to);
    for (const ev of created) {
      const o = ev.args.order.toLowerCase();
      if (!state.orders[o]) state.orders[o] = { member: ev.args.member, round: Number(ev.args.round), done: false };
    }
    const exited = await ledger.queryFilter(ledger.filters.Exited(), from, to);
    for (const ev of exited) if (!state.exitQueue.includes(ev.args.user)) state.exitQueue.push(ev.args.user);
    state.lastBlock = to;
    from = to + 1;
  }
  save();
}

// ------------------------------------------------------------------ 每天重新排队
async function refillQueueIfNewDay(nowTs) {
  const day = Math.floor((nowTs + 28800) / 86400);
  if (day === queueDay) return;
  queueDay = day;
  queue = shuffle(Object.keys(state.orders).filter((a) => !state.orders[a].done));
  retry.clear();
  log(`新的一天 (马来西亚时间第 ${day} 天)，${queue.length} 个订单排队，随机顺序`);
}

// ------------------------------------------------------------------ 处理一个订单
async function handleOrder(addr, nowTs) {
  const o = new ethers.Contract(addr, orderAbi, wallet);
  const [daysDone, startDay, settled] = await Promise.all([o.daysDone(), o.startDay(), o.settled()]);
  if (settled || Number(daysDone) >= 365) { state.orders[addr].done = true; save(); return false; }
  const m = state.orders[addr];
  const live = await ledger.orderLive(m.member, m.round);
  if (!live) { if (useIndex && !state.exitQueue.includes(m.member)) { state.exitQueue.push(m.member); save(); } return false; } // 会员出局了，由 settleMany 处理
  const due = Math.min(Math.floor((nowTs + 28800) / 86400) - Number(startDay) + 1, 365);
  if (due <= Number(daysDone)) return false; // 今天的已经买过了
  try {
    await o.buyToday.staticCall();
  } catch (e) {
    const n = (retry.get(addr) || 0) + 1; retry.set(addr, n);
    log(`订单 ${addr} 暂时买不了 (${n}/3): ${e.shortMessage || e.message}`);
    return n < 3; // 最多再试 2 次
  }
  try {
    await send(o, 'buyToday');
  } catch (e) {
    const n = (retry.get(addr) || 0) + 1; retry.set(addr, n);
    log(`订单 ${addr} 发送失败 (${n}/5)，稍后重试: ${e.shortMessage || e.message}`);
    return n < 5; // 失败不丢单，排回队尾，最多 5 次（隔天重新排队时清零）
  }
  log(`买入 ${addr}  (第 ${Number(daysDone) + 1} 天起)`);
  return true; // 还可能漏天要补，排回队尾，轮流来
}

// ------------------------------------------------------------------ 日常维护
let lastObs = 0;
async function housekeeping(nowTs) {
  // 每一项独立：失败就退避一阵、返回 false，让订单队列继续跑，不会被维护卡死。
  // 1) VAULT 价格快照：每 30 分钟一次（主池不再需要快照）
  if (ready('observe', nowTs)) {
    const lastObsT = Number((await guard.s1()).t);
    if (nowTs >= lastObsT + 1800) {
      try { await send(guard, 'observe'); log('报价快照已更新'); return true; }
      catch (e) { log('⚠ observe 失败（60 秒后再试，期间买入会因报价过期而暂停）', e.shortMessage || e.message); backoff('observe', nowTs, 60); }
    }
  }
  // 2) 税分发：间隔 >= 1 小时，且有税可分
  if (ready('distribute', nowTs)) {
    const last = Number(await dist.lastDist());
    if (nowTs >= last + 3600) {
      const bal = await ever.balanceOf(A.dist);
      if (bal > 0n) {
        try { await dist.distribute.staticCall(); await send(dist, 'distribute'); log('税已分发'); return true; }
        catch (e) { log('distribute 暂时不行', e.shortMessage || e.message); backoff('distribute', nowTs, 300); }
      }
    }
  }
  // 3) 活跃奖金月结算（过了月底，按顺序一个月一个月结）
  if (ready('settle', nowTs)) {
    try {
      if ((await bonus.nextToSettle()) < (await bonus.currentMonth())) { await send(bonus, 'settle'); log('活跃奖金已结算一个月'); return true; }
    } catch (e) { log('settle 失败', e.shortMessage || e.message); backoff('settle', nowTs, 300); }
  }
  // 4) 出局会员的订单：确认 unsettled == 0 才算完成；没完成就排到队尾，下次再来
  if (state.exitQueue.length && ready('exit', nowTs)) {
    const user = state.exitQueue[0];
    try {
      const n = Number(await factory.orderCount(user));
      for (let from = 0; from < n; from += 20) await send(factory, 'settleMany', [user, from, from + 20]);
      if ((await factory.unsettled(user)) === 0n) {
        state.exitQueue.shift(); exitTries.delete(user); save();
        log(`已处理出局会员 ${user} 的订单`);
      } else {
        throw new Error('还有订单没清完');
      }
    } catch (e) {
      const t = (exitTries.get(user) || 0) + 1; exitTries.set(user, t);
      log(`⚠ 出局会员 ${user} 清理未完成 (${t})：`, e.shortMessage || e.message);
      state.exitQueue.push(state.exitQueue.shift()); save(); // 排到队尾，不挡后面的人
      backoff('exit', nowTs, Math.min(60 * t, 600));
    }
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ 主循环
async function main() {
  log(`机器人钱包 ${wallet.address}，间隔 ${INTERVAL_MS}ms${sendProvider ? '，私密通道已开' : ''}`);
  let lastDiscover = 0;
  for (;;) {
    try {
      const bal = await provider.getBalance(wallet.address);
      if (bal < MIN_BNB) log(`⚠ 机器人钱包 BNB 不够了：${ethers.formatEther(bal)}，请充值`);

      if (Date.now() - lastDiscover > 15_000) { await discover(); lastDiscover = Date.now(); }
      const nowTs = (await provider.getBlock('latest')).timestamp;
      await refillQueueIfNewDay(nowTs);

      let didTx = await housekeeping(nowTs);
      if (!didTx && queue.length) {
        const addr = queue.shift();
        const again = await handleOrder(addr, nowTs);
        if (again) queue.push(addr);
        didTx = true;
      }
      await sleep(didTx ? INTERVAL_MS : IDLE_MS);
    } catch (e) {
      log('出错（5 秒后继续）：', e.shortMessage || e.message);
      await sleep(5000);
    }
  }
}
main();
