import {rgbHex} from './grid.js';

export function parseHexColor(text,where){
  if(typeof text!=='string')throw new Error(`${where} 颜色须为 RRGGBB 十六进制字符串。`);
  const m=text.trim().replace(/^#/,'');
  if(!/^[0-9a-fA-F]{6}$/.test(m))throw new Error(`${where} 颜色 ${text} 非法，须为 6 位十六进制。`);
  return parseInt(m,16);
}
export function loadOrder(raw,grid){
  const o=JSON.parse(JSON.stringify(raw));
  if(!Array.isArray(o.hardware)||!o.hardware.length)throw new Error('工单须给出非空 hardware 硬件色列表。');
  const hardware=o.hardware.map((v,i)=>parseHexColor(v,`hardware[${i}]`));
  if(new Set(hardware).size!==hardware.length)throw new Error('硬件色存在重复。');
  const P=hardware.length;
  const B=o.nonZeroSlots;
  if(!Number.isInteger(B)||B<1||B>255)throw new Error('nonZeroSlots 须为 1..255 之间的整数（8 位索引 PNG 上限）。');
  if(B>P)throw new Error('nonZeroSlots 不能超过硬件色数。');
  const reserved=[];
  for(const r of o.reserved??[]){
    const color=parseHexColor(r.color,'reserved'),slot=r.slot;
    if(!Number.isInteger(slot)||slot<1||slot>B)throw new Error(`保留色 ${r.color} 的固定槽 ${slot} 越界（允许 1..${B}）。`);
    const hc=hardware.indexOf(color);
    if(hc<0)throw new Error(`保留色 ${r.color} 不在硬件色表中。`);
    if(reserved.some(q=>q.slot===slot))throw new Error(`槽 ${slot} 被多个保留色占用。`);
    if(reserved.some(q=>q.hc===hc))throw new Error(`硬件色 ${r.color} 被重复保留。`);
    reserved.push({hc,slot,color});
  }
  const bw=o.block?.width??16,bh=o.block?.height??16;
  if(!Number.isInteger(bw)||!Number.isInteger(bh)||bw<1||bh<1)throw new Error('block.width/block.height 须为正整数。');
  const K=o.blockMaxColors;
  if(!Number.isInteger(K)||K<1)throw new Error('blockMaxColors 须为正整数。');
  const inside=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<grid.width&&y<grid.height;
  const cellIndex=(entry,where)=>{
    const [x,y]=entry;
    if(!inside(x,y))throw new Error(`${where} 坐标 [${x},${y}] 越界。`);
    return y*grid.width+x;
  };
  const protect=new Set((o.protect??[]).map((e,i)=>cellIndex(e,`protect[${i}]`)));
  const retain=new Map();
  for(const [i,e] of (o.retain??[]).entries()){
    const idx=cellIndex(e,`retain[${i}]`);
    if(grid.transparent[idx])throw new Error(`retain[${i}] 指向全透格，不能锁色。`);
    const oc=grid.origColor[idx],orig=grid.rgbOf[oc];
    const hc=hardware.indexOf(orig);
    if(hc<0)throw new Error(`retain[${i}] 原色 ${rgbHex(orig)} 不在硬件色表，无法留用锁色。`);
    retain.set(idx,hc);protect.add(idx);
  }
  if(!o.cost||typeof o.cost!=='object')throw new Error('工单须给出 cost 代价表。');
  const cost=grid.rgbOf.map((rgb,oc)=>{
    const key=rgbHex(rgb);
    const row=o.cost[key]??o.cost[key.toLowerCase()];
    if(!Array.isArray(row)||row.length!==P)throw new Error(`cost.${key} 须为长度 ${P} 的数组（与 hardware 对齐）。`);
    if(row.some(v=>!Number.isInteger(v)||v<0))throw new Error(`cost.${key} 含非负整数以外的值。`);
    return row.slice();
  });
  const cap=o.costCap,cutCap=o.cutCostCap;
  if(!Number.isInteger(cap)||cap<0)throw new Error('costCap 须为非负整数。');
  if(!Number.isInteger(cutCap)||cutCap<0)throw new Error('cutCostCap 须为非负整数。');
  if(!Number.isInteger(o.targetWidth)||o.targetWidth<1||o.targetWidth>grid.width)throw new Error('targetWidth 须为 1..原图宽度的整数。');
  return {
    name:o.name??'工单',hardware,B,P,reserved,bw,bh,K,
    protect:[...protect].sort((a,b)=>a-b),retain,
    cost,costCap:cap,cutCostCap:cutCap,targetWidth:o.targetWidth,
    // 束搜索以节点预算为硬上限：每节点含一次 k 条缝 DP，预算取运行时可承受量级；
    // 触发截断时结果标记 exact=false（近似），不冒充实解。
    nodeBudget:o.nodeBudget??800,leafBudget:o.leafBudget??64,beam:o.beam??4,
  };
}
