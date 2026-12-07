// 受约束颜色分配（分支限界）。
// 同原色可分到不同合法硬件色；每硬件色至多一槽（同一硬件色全体共占一个槽）。
// 变量聚合为 (原色, 块)：该格集合在同一方块约束下；逐格锁色作为强制前置约束。
// 约束：非零槽占用 <=B；每矩形块不同硬件色数 <=K；总代价 <=cap；保留色固定槽恒占额。
export function solveAssignment(cells,order){
  const {P,B,K,cost,reserved,costCap}=order;

  // 前置：锁色/保留色直接占用全局与块色名额，并做可行性校验。
  const global=new Set(reserved.map(r=>r.hc));   // 保留色固定槽：始终占全局名额
  const blockSet=new Map();
  const touch=(block,hc)=>{if(!blockSet.has(block))blockSet.set(block,new Set());blockSet.get(block).add(hc);};
  for(const c of cells)if(c.lock>=0){              // 留用锁色：占全局与所在块名额
    global.add(c.lock);touch(c.block,c.lock);
  }
  for(const [,set] of blockSet)if(set.size>K)return {best:null,exact:true,reason:'lock_block_overflow'};
  if(global.size>B)return {best:null,exact:true,reason:'global_overflow'};

  // 聚合变量：同 (原色,块) 的非锁色格代价结构相同，合为一个变量（拆分只会增加块内色数，
  // 不可能更优）；留用锁色格需要独立硬件色，各自成为单格变量以保留完整可行性。
  const groups=new Map();
  const variables=[];
  for(const c of cells){
    if(c.lock>=0){variables.push({orig:c.orig,block:c.block,count:1,forced:new Map([[c.id,c.lock]]),ids:[c.id]});continue;}
    const key=`${c.orig}|${c.block}`;
    if(!groups.has(key))groups.set(key,{orig:c.orig,block:c.block,ids:[]});
    groups.get(key).ids.push(c.id);
  }
  for(const g of groups.values())
    variables.push({orig:g.orig,block:g.block,count:g.ids.length,forced:new Map(),ids:g.ids});

  let best=Infinity,bestAssign=null,nodes=0,exact=true;
  const chosen=new Array(variables.length).fill(null); // 每个变量 -> 硬件色

  const colorsOf=(b)=>blockSet.get(b)??new Set();
  function legal(v,hc){
    if([...v.forced.values()].some(x=>x!==hc))return false;
    if(global.has(hc))return true;
    if(global.size>=B)return false;
    const bs=colorsOf(v.block);
    if(!bs.has(hc)&&bs.size>=K)return false;
    return true;
  }
  function lowerBound(from){
    let sum=0;
    for(let k=from;k<variables.length;k++){
      const v=variables[k],row=cost[v.orig];let m=Infinity;
      for(let hc=0;hc<P;hc++)if(legal(v,hc))m=Math.min(m,row[hc]);
      if(!Number.isFinite(m))return Infinity;
      sum+=m*v.count;
    }
    return sum;
  }
  function dfs(from,current){
    if(++nodes>order.nodeBudget){exact=false;return;}
    if(current>costCap)return;
    const lb=lowerBound(from);
    if(!Number.isFinite(lb)||current+lb>=best)return;
    if(from===variables.length){best=current;bestAssign=chosen.slice();return;}
    let pick=-1,opts=null;
    for(let k=from;k<variables.length;k++){
      const v=variables[k],list=[];
      for(let hc=0;hc<P;hc++)if(legal(v,hc))list.push(hc);
      if(!list.length)return;
      if(pick<0||list.length<opts.length){pick=k;opts=list;}
    }
    const v=variables[pick];
    [variables[from],variables[pick]]=[variables[pick],variables[from]];
    opts.sort((a,b)=>cost[v.orig][a]-cost[v.orig][b]||a-b);
    for(const hc of opts){
      const newGlobal=!global.has(hc);const bs=colorsOf(v.block);const newBlock=!bs.has(hc);
      global.add(hc);touch(v.block,hc);chosen[from]=hc;
      dfs(from+1,current+cost[v.orig][hc]*v.count);
      chosen[from]=null;
      if(newBlock)blockSet.get(v.block).delete(hc);
      if(newGlobal)global.delete(hc);
    }
    [variables[from],variables[pick]]=[variables[pick],variables[from]];
  }
  const floor=variables.reduce((s,v)=>s+Math.min(...cost[v.orig])*v.count,0);
  if(floor>costCap)return {best:null,exact:true,reason:'cost_floor_exceeds_cap'};

  dfs(0,0);
  if(bestAssign===null)return {best:null,exact,reason:exact?'infeasible':'budget_exhausted'};

  // 展开为逐格分配。
  const perCell=new Map();
  variables.forEach((v,k)=>{for(const id of v.ids)perCell.set(id,bestAssign[k]);});
  const bestCells=cells.map(c=>perCell.get(c.id));
  return {best:bestCells,cost:best,exact,reason:null};
}

export function buildSlots(hardware,reserved,usedColors){
  // 槽 0 留给透明；保留色固定槽；其余按硬件色序号升序填入空闲槽，保证确定性。
  const slotByHc=new Map(),taken=new Set();
  for(const r of reserved){slotByHc.set(r.hc,r.slot);taken.add(r.slot);}
  let next=1;
  const take=()=>{while(taken.has(next))next++;taken.add(next);return next;};
  for(const hc of [...usedColors].sort((a,b)=>a-b))if(!slotByHc.has(hc))slotByHc.set(hc,take());
  const maxSlot=Math.max(...slotByHc.values(),0);
  if(maxSlot>255)throw new Error(`需要槽 ${maxSlot}，超出 8 位索引 PNG 的 255 号槽上限。`);
  const palette=Array.from({length:maxSlot+1},()=>[0,0,0]);
  for(const [hc,slot] of slotByHc)palette[slot]=[(hardware[hc]>>>16)&255,(hardware[hc]>>>8)&255,hardware[hc]&255];
  return {slotByHc,palette};
}
