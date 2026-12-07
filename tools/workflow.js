import assert from 'node:assert/strict';
import {writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demo} from '../domain/demo.js';
import {plan} from '../domain/plan.js';
import {raster,pixel,put} from '../domain/raster.js';
import {protection,stamp} from '../domain/mask.js';
import {stroke} from '../domain/brush.js';
import {probe} from '../domain/probe.js';
import {report} from '../domain/report.js';
import {flatten} from '../domain/flatten.js';
import {bundle} from '../domain/bundle.js';
import {bundleReport,inspectKept,inspectRemoved,inspectSeam} from '../domain/bundleReport.js';
import {encodePng} from '../domain/png.js';
import {energy} from '../domain/energy.js';
const blank=()=>({image:raster(7,6),mask:protection(7,6)});
const both=()=>{const {image,mask}=blank();return {image,mask,result:plan(image,mask,{width:5,height:4})};};
const checks={
  crop(){const {image,mask}=demo();const out=plan(image,mask,{width:210,height:136});assert.equal(out.image.width,210);assert.equal(out.records.length,14);},
  horizontal(){const {result}=both();assert.deepEqual([result.image.width,result.image.height],[5,4]);assert.deepEqual(result.records.map(r=>r.axis),['x','x','y','y']);},
  mask(){const {image,mask}=demo();const kept=plan(image,mask,{width:216,height:128});assert.equal(kept.mask.reduce((a,b)=>a+b),mask.reduce((a,b)=>a+b));assert.equal(kept.records.some(r=>r.removed.some(i=>mask[i])),false);},
  blocked(){const {image,mask}=blank();mask.fill(1,21,28);const result=plan(image,mask,{width:5,height:6});assert.equal(result.blocked,true);assert.equal(result.image.width,7);},
  provenance(){const {image,mask}=blank();for(let y=0;y<6;y++)for(let x=0;x<7;x++)put(image,x,y,[x*10,y*10,0,255]);const result=plan(image,mask,{width:5,height:4});const hit=probe(result,image,3,2);assert.deepEqual(pixel(result.image,3,2),pixel(image,...hit.source));},
  export(){const {image,result}=both();const summary=report(image,result);assert.deepEqual(summary.actual,[5,4]);assert.deepEqual(summary.seams.map(r=>r.removed.length),[6,6,5,5]);},
  stroke(){const {image,mask}=blank();const painted=stroke(mask,7,6,[1,1],[5,1],1,true);for(let x=1;x<=5;x++)assert.equal(painted[7+x],1);const erased=stamp(painted,7,6,3,1,2,false);assert.equal(erased[10],0);assert.ok(plan(image,erased,{width:6,height:6}).records.length);},
  limits(){const {image,mask}=blank();assert.throws(()=>plan(image,mask,{width:8,height:4}),/目标宽高/);assert.deepEqual(plan(image,mask,{width:7,height:6}).image,image);},
  hidden(){const {image,mask}=blank();for(let y=0;y<6;y++) put(image,3,y,[255,12,150,0]);const result=plan(image,mask,{width:6,height:6});assert.equal(result.records[0].cost,0);},
  stable(){const {image,mask,result}=both();assert.deepEqual(result.origins,plan(image,mask,{width:5,height:4}).origins);assert.equal(new Set(result.origins).size,20);},
};

// ---- 合订本摊平裁缺扫流程的夹具 ----
const scan=(width=10,height=6)=>{
  const image=raster(width,height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) put(image,x,y,[(x*23)%256,(y*40+30)%256,(x*7+y*13)%256,255]);
  return {image,protect:protection(width,height),missing:new Uint8Array(width*height)};
};
// 每行 flat+1 条边界、坐标跨原稿宽 source（可含折线偏移），严格单调；摊平宽为 flat。
const rulers=(height,source,flat,bend=0)=>Array.from({length:height},(_,y)=>{
  const shift=Math.min(0.5,bend*(y%2?0.5:-0.5));
  return Array.from({length:flat+1},(_,i)=>source*i/flat+ (i===0||i===flat?0:shift));
});
const workOrder=(height,source,flat,target,bend=0)=>({flattenWidth:flat,targetWidth:target,rulers:rulers(height,source,flat,bend)});

Object.assign(checks,{
  flattenRuler(){
    const {image}=scan(8,4);
    const flat=flatten(image,new Uint8Array(32),new Uint8Array(32),{flattenWidth:8,targetWidth:8,rulers:rulers(4,8,8)});
    assert.equal(flat.image.width,8);assert.equal(flat.image.height,4);
    assert.deepEqual(Array.from(pixel(flat.image,3,2)),Array.from(pixel(image,3,2)));
    assert.throws(()=>flatten(image,new Uint8Array(32),new Uint8Array(32),{flattenWidth:8,targetWidth:8,rulers:[rulers(4,8,8)[0]]}),/标尺行数/);
    const bad=rulers(4,8,8);bad[1][3]=bad[1][2];
    assert.throws(()=>flatten(image,new Uint8Array(32),new Uint8Array(32),{flattenWidth:8,targetWidth:8,rulers:bad}),/严格单调/);
  },
  flattenPremul(){
    const {image,protect}=scan(8,3);
    // 半透明格与不透明格各占一半长度，预乘加权后 alpha 为中值，RGB 仅来自有效覆盖。
    put(image,2,0,[200,100,50,128]);put(image,3,0,[40,60,80,255]);
    const flat=flatten(image,protect,new Uint8Array(24),{flattenWidth:4,targetWidth:4,
      rulers:Array.from({length:3},()=>[0,2,4,6,8])});
    const [r,g,b,a]=pixel(flat.image,1,0);
    assert.equal(a,Math.round(((128/255)*2+1*2)/4*255));
    assert.ok(r>40&&r<200&&g>60&&g<100);
  },
  flattenGap(){
    const {image,protect,missing}=scan(8,3);
    missing[2]=1; // 缺扫原稿像素
    const flat=flatten(image,protect,missing,{flattenWidth:4,targetWidth:4,rulers:Array.from({length:3},()=>[0,2,4,6,8])});
    assert.equal(flat.missing[1],1); // 含正长度缺扫贡献 => 缺采
    const over=flatten(image,protect,new Uint8Array(24),{flattenWidth:4,targetWidth:4,
      rulers:Array.from({length:3},()=>[-1,1,3,5,7])});
    assert.equal(over.missing[0],1); // 正长度图外 => 缺采
    assert.deepEqual(Array.from(pixel(over.image,0,0)),[0,0,0,0]);
  },
  flattenProtect(){
    const {image,protect}=scan(8,2);
    protect[5]=1;
    const flat=flatten(image,protect,new Uint8Array(16),{flattenWidth:4,targetWidth:4,rulers:Array.from({length:2},()=>[0,2,4,6,8])});
    assert.equal(flat.protect[2],1); // 任一正长度保护贡献 => 不可裁
    assert.equal(flat.protect[0],0);
  },
  trimCover(){
    const {image,protect,missing}=scan(10,6);
    missing[2*10+3]=1; // 第 2 行原稿缺扫，按标尺落进相邻两个平展格
    const result=bundle(image,protect,missing,workOrder(6,10,8,6));
    assert.equal(result.ok,true);assert.equal(result.cut.image.width,6);
    assert.equal(result.flattenWidth,8);assert.equal(result.targetWidth,6);
    assert.ok(result.missing.total>=1);
    assert.equal(result.missing.covered,result.missing.total); // 全部缺采均被裁线覆盖
    assert.equal(result.seams.length,6);assert.equal(result.seams[0].length,2);
    // 相邻行至多偏一格、每行互异
    for(let y=0;y<6;y++){assert.equal(new Set(result.seams[y]).size,2);
      if(y)for(let i=0;i<2;i++)assert.ok(Math.abs(result.seams[y][i]-result.seams[y-1][i])<=1);}
  },
  trimEnergy(){
    const {image,protect}=scan(10,5);
    const a=bundle(image,protect,new Uint8Array(50),workOrder(5,10,9,8));
    const b=bundle(image,protect,new Uint8Array(50),workOrder(5,10,9,8));
    assert.equal(a.cost,b.cost); // 同一未裁摊平图、确定性、可行最小
    assert.ok(a.cost>0);
    const removed=new Set(a.cut.removed.map(c=>c.y*100+c.cell));
    assert.equal(removed.size,a.cut.removed.length);
  },
  trimBlockedProtect(){
    const {image,protect}=scan(8,4);
    protect.fill(1,1*8,2*8); // 整行保护 => 直接撞保护
    const result=bundle(image,protect,new Uint8Array(32),workOrder(4,8,6,5));
    assert.equal(result.ok,false);assert.equal(result.blocked,'protection');
  },
  trimBlockedUnreachable(){
    const {image,protect}=scan(8,4);
    // 每行都有 4 个开口（够 3 条缝），但相邻行开口列错开 2 格以上，8 邻接接续不上 => 路径不可接。
    for(let y=0;y<4;y++){
      const open=y%2?new Set([4,5,6,7]):new Set([0,1,2,3]);
      for(let x=0;x<8;x++)protect[y*8+x]=open.has(x)?0:1;
    }
    const result=bundle(image,protect,new Uint8Array(32),workOrder(4,8,8,5));
    assert.equal(result.ok,false);assert.equal(result.blocked,'unreachable');
  },
  trimProvenance(){
    const {image,protect}=scan(10,5);
    const result=bundle(image,protect,new Uint8Array(50),workOrder(5,10,8,5));
    const kept=inspectKept(result.cut,0,1);
    assert.ok(kept.contributions.length>=1);assert.ok(kept.occupied>0);
    const removed=inspectRemoved(result.cut);
    assert.equal(removed.length,5*3); // 平展宽 8 裁到 5 => 每行删 3 格
    assert.ok(removed.every(c=>Array.isArray(c.contributions)&&c.ruler[1]>c.ruler[0]));
    const line=inspectSeam(result.cut,0);
    assert.equal(line.length,5);
    assert.ok(line.every(step=>step.contributions&&step.occupied>=0));
    const json=bundleReport(result);
    assert.deepEqual(json.actual,[5,5]);assert.equal(json.seams.length,5);
  },
  trimPng(){
    const {image,protect}=scan(10,4);
    const result=bundle(image,protect,new Uint8Array(40),workOrder(4,10,8,7));
    const bytes=encodePng(result.cut.image);
    assert.deepEqual(Array.from(bytes.subarray(0,8)),[137,80,78,71,13,10,26,10]);
    const dir=mkdtempSync(join(tmpdir(),'flatten-'));
    const file=join(dir,'cut.png');writeFileSync(file,bytes);
    assert.ok(bytes.length>40);
    assert.deepEqual([result.cut.image.width,result.cut.image.height],[7,4]);
  },
  trimOptimal(){
    // 小网格暴力枚举全部合法 k 缝组合，验证流解取得覆盖优先、能量最小的可行最优值。
    const {image,protect,missing}=scan(6,4);
    missing[1*6+2]=1;
    const order=workOrder(4,6,6,4); // 删 2 条
    const result=bundle(image,protect,missing,order);
    assert.equal(result.ok,true);
    const values=energy(result.flat.image);
    const flatMissing=result.flat.missing;
    const W=6,H=4,K=2;
    let best=Infinity,bestCover=-1;
    const combos=arr=>arr.flatMap((v,i)=>arr.slice(i+1).map(w=>[v,w]));
    const first=combos([...Array(W).keys()]);
    let frontier=first.map(cols=>({rows:[cols],cost:cols.reduce((s,x)=>s+values[x],0),cover:cols.some(x=>flatMissing[x])?1:0}));
    for(let y=1;y<H;y++){
      const next=[];
      for(const state of frontier)for(const cols of first){
        const prev=state.rows.at(-1);
        if(cols.some((x,i)=>Math.abs(x-prev[i])>1))continue;
        if(cols.some(x=>protect[y*W+x]))continue;
        next.push({rows:[...state.rows,cols],cost:state.cost+cols.reduce((s,x)=>s+values[y*W+x],0),
          cover:state.cover+cols.filter(x=>flatMissing[y*W+x]).length});
      }
      frontier=next;
    }
    for(const s of frontier){if(s.cover>bestCover||(s.cover===bestCover&&s.cost<best)){bestCover=s.cover;best=s.cost;}}
    assert.equal(result.missing.covered,result.missing.total);
    assert.ok(Math.abs(result.cost-best)<1e-9);
  },
  trimOrderValidation(){
    const {image,protect,missing}=scan(8,3);
    const good=workOrder(3,8,6,4);
    assert.throws(()=>bundle(image,protect,missing,{...good,flattenWidth:9}),/摊平宽度/);
    assert.throws(()=>bundle(image,protect,missing,{...good,targetWidth:8}),/目标宽度/);
    const nonMono=workOrder(3,8,6,4);nonMono.rulers[0][2]=nonMono.rulers[0][1];
    assert.throws(()=>bundle(image,protect,missing,nonMono),/严格单调/);
    const fewerRows=workOrder(3,8,6,4);fewerRows.rulers.pop();
    assert.throws(()=>bundle(image,protect,missing,fewerRows),/标尺行数/);
  },
});

const ids=process.argv.length>2?process.argv.slice(2):Object.keys(checks);
for(const id of ids){
  if(!Object.hasOwn(checks,id))throw new Error(`未知流程：${id}`);
  checks[id]();
  console.log(`通过 ${id}`);
}
