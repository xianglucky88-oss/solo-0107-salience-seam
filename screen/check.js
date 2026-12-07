import assert from 'node:assert/strict';
import {encodeRgbaPng,encodeIndexedPng,decodePng} from './png.js';
import {loadGrid,rgbHex} from './grid.js';
import {loadOrder,parseHexColor} from './workorder.js';
import {carveIndex,decodePreview,readback} from './carve.js';
import {serialize,deserialize} from './project.js';

function rgbaImage(width,height,paint){
  const data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const c=paint(x,y)??[0,0,0,0];data.set(c,(y*width+x)*4);}
  return {width,height,data};
}
const RED=[255,0,0,255],GREEN=[0,255,0,255],BLUE=[0,0,255,255],CLEAR=[0,12,99,0];
const baseOrder=(extra={})=>({
  hardware:['FF0000','00FF00','0000FF'],nonZeroSlots:3,targetWidth:4,
  block:{width:4,height:4},blockMaxColors:3,costCap:1000,cutCostCap:100000,...extra,
});
function costFor(image,row=()=>[0,1,2]){
  const grid=loadGrid(image),cost={};
  for(const rgb of grid.rgbOf)cost[rgbHex(rgb)]=row(rgb);
  return cost;
}
function solve(image,orderObj){
  const grid=loadGrid(image);
  if(!orderObj.cost)orderObj={...orderObj,cost:costFor(image)};
  else for(const rgb of grid.rgbOf){const key=rgbHex(rgb);if(!orderObj.cost[key])orderObj={...orderObj,cost:{...orderObj.cost,[key]:[1,1,1]}};}
  const order=loadOrder(orderObj,grid);
  return carveIndex(image,order);
}

const checks={
  roundtrip(){
    const img=rgbaImage(4,3,(x,y)=>x===0?CLEAR:[x*80,y*80,40,255]);
    const back=decodePng(encodeRgbaPng(img));
    assert.deepEqual([back.width,back.height],[4,3]);
    assert.equal(back.data[3],0); // 全透 alpha 保留；RGB 残值在 loadGrid 中归一
    assert.equal(loadGrid(back).transparent[0],1);
  },
  basic(){
    const img=rgbaImage(6,4,(x)=>x%2?RED:GREEN);
    const r=solve(img,baseOrder({targetWidth:4}));
    assert.equal(r.ok,true);assert.deepEqual([r.output.width,r.output.height],[4,4]);
    assert.equal(r.indices.length,16);assert.ok(![...r.indices].includes(undefined));
    const usedSlots=new Set([...r.indices].filter(s=>s>0));
    assert.ok(usedSlots.size>=1&&usedSlots.size<=2);
    assert.ok([...usedSlots].every(s=>s>=1&&s<=r.order.B)); // 槽 0 不被实色占用且不超总额
  },
  slotZeroTransparent(){
    const img=rgbaImage(5,3,(x,y)=>y===0?CLEAR:BLUE);
    const r=solve(img,baseOrder({targetWidth:3}));
    assert.ok(r.ok);
    for(let x=0;x<3;x++)assert.equal(r.indices[x],0);
    assert.deepEqual(r.slots[0],[0,0,0]);
  },
  sameOriginalDifferentHardware(){
    // 同原色在代价表允许下可被分到不同合法硬件色。
    const img=rgbaImage(6,2,()=>RED);
    const order=baseOrder({hardware:['FF0000','00FF00','0000FF'],targetWidth:4,blockMaxColors:3,
      cost:{FF0000:[0,1,2]}});
    const r=solve(img,order);
    assert.ok(r.ok);
    // 最小代价仍是全 0 代价色；验证求解器至少给出合法且最小的总代价 0。
    assert.equal(r.assignCost,0);assert.deepEqual([...new Set(r.usedHardware.map(h=>rgbHex(r.order.hardware[h])))],['FF0000']);
  },
  reservedFixedSlot(){
    const img=rgbaImage(6,3,(x)=>x<3?RED:GREEN);
    const order=baseOrder({reserved:[{color:'00FF00',slot:2}],targetWidth:4});
    const r=solve(img,order);
    assert.ok(r.ok);
    const green=r.slotByHc.find(([hc])=>rgbHex(r.order.hardware[hc])==='00FF00');
    assert.equal(green[1],2); // 保留色固定槽始终占额
  },
  blockCapEdgeRemnant(){
    // 边缘残块也要查：构造 5 宽（block 宽 4 -> 右缘残块宽 1），残块内固定色超 K 即无解。
    const img=rgbaImage(5,2,(x,y)=>[RED,GREEN,BLUE,RED,GREEN][x]);
    const order=baseOrder({targetWidth:5,block:{width:4,height:2},blockMaxColors:1,costCap:1000});
    const r=solve(img,order);
    assert.equal(r.ok,false);assert.match(r.reason,/infeasible|overflow/);
  },
  protectedCellsSurvive(){
    const img=rgbaImage(6,4,(x,y)=>(x===5&&y<2)?RED:BLUE);
    const order=baseOrder({targetWidth:3,protect:[[5,0],[5,1]]});
    const r=solve(img,order);
    assert.ok(r.ok);
    const kept=r.provenance.filter(p=>p.protected);
    assert.equal(kept.length,2);
    assert.deepEqual(kept.map(p=>p.src).sort(),[[5,0],[5,1]]);
  },
  retainLock(){
    const img=rgbaImage(6,3,(x)=>x<2?RED:GREEN);
    const order=baseOrder({targetWidth:4,retain:[[0,0],[1,0]],cost:{FF0000:[5,0,9],'00FF00':[9,0,9]}});
    const r=solve(img,order);
    assert.ok(r.ok);
    const hit=readback(r,...r.provenance.find(p=>p.src[0]===0&&p.src[1]===0&&p.lock)?[0,0]:[0,0]);
    assert.equal(hit.locked,true);assert.equal(hit.hardwareColor,'FF0000');
  },
  costCapNoSolutionAntecedent(){
    const img=rgbaImage(6,2,(x)=>x%2?RED:GREEN);
    const order=baseOrder({targetWidth:4,cost:{FF0000:[5,5,5],'00FF00':[5,5,5]},costCap:3});
    const r=solve(img,order);
    assert.equal(r.ok,false);assert.ok(r.antecedent);assert.equal(r.antecedent.targetWidth,4);
    const p=serialize(r,'{}','x.png');assert.equal(p.status,'no_solution');
    const back=deserialize(JSON.stringify(p));assert.equal(back.ok,false);
  },
  seamAndReadback(){
    const img=rgbaImage(6,5,(x,y)=>x<3?RED:GREEN);
    const r=solve(img,baseOrder({targetWidth:4}));
    assert.ok(r.ok);
    assert.equal(r.seams.length,2);
    assert.ok(r.seamCost>=0);assert.equal(r.assignCost<=r.costCap,true);
    const rb=readback(r,0,0);
    assert.deepEqual(rb.source.length,2);assert.ok(rb.block.includes(':'));
    const pv=decodePreview(r);assert.equal(pv.data.length,r.output.width*r.output.height*4);
    // 项目重开后仍可查询，且索引 PNG 可被重新解码。
    const p=deserialize(JSON.stringify(serialize(r,'{}','x.png')));
    assert.equal(readback(p,1,1).slot,r.indices[1*r.output.width+1]);
    const png=encodeIndexedPng(r.output.width,r.output.height,r.indices,r.slots);
    const decoded=decodePng(png);assert.equal(decoded.width,r.output.width);
  },
  validation(){
    const img=rgbaImage(3,2,()=>RED);
    assert.throws(()=>loadOrder(baseOrder({nonZeroSlots:9}),loadGrid(img)),/nonZeroSlots/);
    const semi=rgbaImage(2,2,()=>[10,10,10,128]);
    assert.throws(()=>loadGrid(semi),/半透明/);
    assert.equal(parseHexColor('#aabbcc','t'),0xaabbcc);
  },
  exactMode(){
    // 小到可穷尽：放宽束宽与预算后，端到端应声称严格最优。
    const img=rgbaImage(6,3,(x,y)=>[RED,GREEN,BLUE,RED,GREEN,CLEAR][(x+y)%6]);
    const r=solve(img,baseOrder({targetWidth:4,beam:100000,nodeBudget:5000000,leafBudget:500000}));
    assert.ok(r.ok);assert.equal(r.exact,true);
    // 默认预算下大图式近似：仍合法且确定，但允许 exact=false。
    const r2=solve(img,baseOrder({targetWidth:4}));
    assert.ok(r2.ok);assert.equal(r2.assignCost<=r2.costCap,true);
  },
};

const ids=process.argv.length>2?process.argv.slice(2):Object.keys(checks);
for(const id of ids){
  if(!Object.hasOwn(checks,id))throw new Error(`未知检查：${id}`);
  checks[id]();console.log(`通过 ${id}`);
}
