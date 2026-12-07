// 分层平面网络的最小费用流（SPFA 最短路增广）。
// 每个图格拆成进/出节点，容量 1、费用为该格能量（缺采格附加负向奖励以保证先覆盖缺采）。
// 相邻层仅允许列号相差至多 1 的接续，从而得到互不交叉重叠、每行至多偏一格的贯通裁线集合。
// 网络为分层 DAG，残余网络中不存在负环，SPFA 可正确处理负费用边。

export function minCostFlow(network, flow) {
  const {count, source, sink, edges} = network;
  const head = new Int32Array(count).fill(-1);
  const next = [], to = [], cap = [], cost = [];
  const addEdge = (u, v, capacity, fee) => {
    next.push(head[u]); to.push(v); cap.push(capacity); cost.push(fee); head[u] = next.length - 1;
    next.push(-1); to.push(u); cap.push(0); cost.push(-fee);
  };
  for (const e of edges) addEdge(e.from, e.to, e.capacity, e.cost);

  // 单条缝可行性：在正向分层 DAG 上做一次与费用无关的连通性 BFS。
  const forward = Array.from({length: count}, () => []);
  for (const e of edges) forward[e.from].push(e.to);
  const reachable = new Uint8Array(count);
  const reachQueue = [source];
  reachable[source] = 1;
  for (let qi = 0; qi < reachQueue.length; qi++)
    for (const v of forward[reachQueue[qi]])
      if (!reachable[v]) { reachable[v] = 1; reachQueue.push(v); }
  if (!reachable[sink]) return {feasible: false};

  const dist = new Float64Array(count);
  const parentEdge = new Int32Array(count);
  const inQueue = new Uint8Array(count);
  let usedCost = 0;

  for (let sent = 0; sent < flow; sent++) {
    dist.fill(Infinity);
    inQueue.fill(0);
    dist[source] = 0;
    const queue = [source];
    inQueue[source] = 1;
    let qHead = 0;
    while (qHead < queue.length) {
      const u = queue[qHead++]; inQueue[u] = 0;
      for (let ei = head[u]; ei !== -1; ei = next[ei]) {
        if (cap[ei] <= 0) continue;
        const v = to[ei], nd = dist[u] + cost[ei];
        if (nd < dist[v]) {
          dist[v] = nd; parentEdge[v] = ei;
          if (!inQueue[v]) { queue.push(v); inQueue[v] = 1; }
        }
      }
    }
    if (!Number.isFinite(dist[sink])) return {feasible: false, sent};
    for (let v = sink; v !== source; v = to[parentEdge[v] ^ 1]) {
      const ei = parentEdge[v];
      cap[ei] -= 1; cap[ei ^ 1] += 1; usedCost += cost[ei];
    }
  }
  return {feasible: true, cost: usedCost, head, next, to, cap, count, source, sink};
}
