import {loadGrid} from './grid.js';
import {kSeams,applyCut} from './seam.js';
import {solveAssignment,buildSlots} from './assign.js';
import {rgbHex} from './grid.js';

function buildCells(grid,order){
  const protect=new Set(order.protect);
  const cells=[];
  for(let i=0;i<grid.width*grid.height;i++){
    const x=i%grid.width,y=Math.floor(i/grid.width);
    const block=`${Math.floor(x/order.bw)}:${Math.floor(y/order.bh)}`;
    cells.push({
      id:i,srcX:x,srcY:y,orig:grid.origColor[i],transparent:grid.transparent[i]===1,
      block,lock:order.retain.get(i)??-1,protected:protect.has(i),hc:-1,
    });
  }
  return cells;
}
// 必要条件快速剪枝，只统计搜索期已确定的信息，不替代末端精确分配。
function necessaryFeasible(cells,order){
  const fixed=new Set(order.reserved.map(r=>r.hc));
  for(const c of cells)if(!c.transparent&&c.lock>=0)fixed.add(c.lock);
  if(fixed.size>order.B)return false;
  // 块内实色格按原色计的种类数是该块硬件色数的下界（同原色才可能同硬件色），下界超 K 即无解。
  const origKinds=new Map();
  for(const c of cells){
    if(c.transparent)continue;
    if(!origKinds.has(c.block))origKinds.set(c.block,new Set());
    origKinds.get(c.block).add(c.orig);
  }
  for(const set of origKinds.values())if(set.size>order.K)return false;
  return true;
}

export function carveIndex(image,orderInput){
  const grid=loadGrid(image);
  const order=orderInput;
  const initial=buildCells(grid,order);
  const protectIds=new Set(order.protect);
  const height=grid.height,startWidth=grid.width;
  if(order.targetWidth>startWidth)throw new Error('目标宽度不能大于原图。');
  // 保护格必须存活：每行保护格数不能超过目标宽度。
  const perRow=new Array(height).fill(0);
  for(const id of protectIds)perRow[Math.floor(id/startWidth)]++;
  const tightRow=perRow.findIndex(n=>n>order.targetWidth);
  if(tightRow>=0)return failure('protect_row_overflow',initial,startWidth,order,0,0,`第 ${tightRow} 行保护格数 ${perRow[tightRow]} 超过目标宽 ${order.targetWidth}。`);

  let leafCount=0,treeNodes=0,exact=true,best=null;
  const history=[],leafMemo=new Map();
  const stateSeen=new Map();   // 存活掩码 -> 已达该状态的最小逐刀代价
  const totalCells=startWidth*height;
  let fullMask=0n;for(let id=0;id<totalCells;id++)fullMask|=(1n<<BigInt(id));

  function leaf(cells,mask,seamTotal,seamLog){
    let result=leafMemo.get(mask);
    if(!result){
      if(leafCount>=order.leafBudget){exact=false;return;}
      leafCount++;
      result=solveAssignment(cells.filter(c=>!c.transparent),order);
      leafMemo.set(mask,result);
    }
    if(!result.exact)exact=false;
    if(result.best===null)return;
    if(!best||result.cost<best.assignCost||(result.cost===best.assignCost&&seamTotal<best.seamCost)){
      const opaque=cells.filter(c=>!c.transparent);
      best={cells:cells.slice(),width:cells.length/height,assign:result.best,
        hcOf:opaque.map((c,k)=>[c.id,result.best[k]]),assignCost:result.cost,
        seamCost:seamTotal,seams:seamLog.slice(),solverExact:result.exact};
    }
  }

  function dfs(cells,width,mask,seamTotal,seamLog,depth){
    if(seamTotal>order.cutCostCap)return;
    const prev=stateSeen.get(mask);
    if(prev!==undefined&&prev<=seamTotal)return;   // 同几何已用不更高的逐刀代价到达
    stateSeen.set(mask,seamTotal);
    if(++treeNodes>order.nodeBudget){exact=false;return;}
    if(width===order.targetWidth){leaf(cells,mask,seamTotal,seamLog);return;}
    const blocked=new Uint8Array(width*height);
    cells.forEach((c,i)=>{if(c.protected)blocked[i]=1;});
    const {seams,truncated}=kSeams(cells,width,height,grid,blocked,order.beam);
    if(truncated)exact=false;
    if(!seams.length){history.push({depth,width,reason:'no_open_seam'});return;}
    for(const s of seams){
      const total=seamTotal+Math.round(s.cost);
      if(total>order.cutCostCap)continue;
      const {next,removedMask}=applyCut(cells,width,height,s.path,mask);
      if(!necessaryFeasible(next,order))continue;
      dfs(next,width-1,mask^removedMask,total,
        [...seamLog,{step:depth+1,widthBefore:width,path:s.path.slice(),cost:Math.round(s.cost)}],depth+1);
    }
  }

  // 贪心先播：每刀只取最省缝，尽快得到一个可行解建立上界，供后续强剪枝。
  function greedy(){
    let cells=initial,width=startWidth,mask=fullMask,seamTotal=0,seamLog=[];
    while(width>order.targetWidth){
      const blocked=new Uint8Array(width*height);
      cells.forEach((c,i)=>{if(c.protected)blocked[i]=1;});
      const {seams}=kSeams(cells,width,height,grid,blocked,1);
      if(!seams.length)return;
      const s=seams[0];seamTotal+=Math.round(s.cost);
      if(seamTotal>order.cutCostCap)return;
      const before=width;
      const r=applyCut(cells,width,height,s.path,mask);
      if(!necessaryFeasible(r.next,order))return;
      cells=r.next;width-=1;mask^=r.removedMask;
      seamLog.push({step:seamLog.length+1,widthBefore:before,path:s.path.slice(),cost:Math.round(s.cost)});
    }
    leaf(cells,mask,seamTotal,seamLog);
  }

  if(!necessaryFeasible(initial,order)){
    return failure('upfront_infeasible',initial,startWidth,order,0,0,'初始图固定色已违反槽额或块色数上限。');
  }
  greedy();
  dfs(initial,startWidth,fullMask,0,[],0);

  if(!best){
    return failure(exact?'no_feasible_plan':'budget_exhausted',initial,startWidth,order,leafCount,treeNodes,
      exact?'在全部可达裁幅方案中无满足约束的分配。':'搜索预算耗尽，未找到可行方案（不代表严格无解）。',{exact,history});
  }

  // 落实分配到格。
  const hcById=new Map(best.hcOf);
  for(const c of best.cells)if(!c.transparent)c.hc=hcById.get(c.id);
  const usedColors=new Set(best.hcOf.map(([,hc])=>hc));
  for(const r of order.reserved)usedColors.add(r.hc);
  const {slotByHc,palette}=buildSlots(order.hardware,order.reserved,usedColors);
  const indices=new Uint8Array(best.width*height);
  const provenance=best.cells.map((c,i)=>{
    const slot=c.transparent?0:slotByHc.get(c.hc);
    indices[i]=slot;
    return {src:[c.srcX,c.srcY],block:c.block,orig:c.transparent?null:rgbHex(grid.rgbOf[c.orig]),
      hardware:c.transparent?null:rgbHex(order.hardware[c.hc]),slot,protected:c.protected,lock:c.lock>=0};
  });

  return {
    ok:true,exact:exact&&best.solverExact,
    input:{width:startWidth,height},output:{width:best.width,height},
    indices,slots:palette,slotByHc:[...slotByHc.entries()],usedHardware:[...usedColors].sort((a,b)=>a-b),
    assignCost:best.assignCost,seamCost:best.seamCost,
    costCap:order.costCap,cutCostCap:order.cutCostCap,
    seams:best.seams,provenance,
    search:{leafCount,treeNodes,beam:order.beam,nodeBudget:order.nodeBudget,leafBudget:order.leafBudget,exact},
    order,grid,
  };
}

function failure(reason,cells,width,order,leafCount,treeNodes,detail,extra={}){
  return {ok:false,reason,detail,antecedent:{
    width,height:cells.length/width,
    protect:order.protect,retain:[...order.retain.entries()].map(([id,hc])=>({id,hc})),
    targetWidth:order.targetWidth,nonZeroSlots:order.B,blockMaxColors:order.K,
    costCap:order.costCap,cutCostCap:order.cutCostCap,
  },search:{leafCount,treeNodes,...extra}};
}

// 预览使用实际索引：按成品调色板解码为 RGBA（槽 0 全透）。
export function decodePreview(result){
  const {width,height}=result.output;
  const rgba=new Uint8ClampedArray(width*result.output.height*4);
  for(let i=0;i<result.indices.length;i++){
    const slot=result.indices[i],rgb=result.slots[slot]??[0,0,0];
    rgba.set([...rgb,slot===0?0:255],i*4);
  }
  return {width,height,data:rgba};
}

// 重开查询：成品 (x,y) -> 原色、解码硬件色、原坐标、所属块、保护/锁色。
export function readback(result,x,y){
  const i=y*result.output.width+x;
  if(i<0||i>=result.provenance.length)throw new Error(`查询坐标 (${x},${y}) 越界。`);
  const p=result.provenance[i];
  return {output:[x,y],source:p.src,block:p.block,slot:p.slot,
    originalColor:p.orig,hardwareColor:p.hardware,protected:p.protected,locked:p.lock};
}
