import assert from 'node:assert/strict';
import {demo} from '../domain/demo.js';
import {plan} from '../domain/plan.js';
import {raster,pixel,put} from '../domain/raster.js';
import {protection,stamp} from '../domain/mask.js';
import {stroke} from '../domain/brush.js';
import {probe} from '../domain/probe.js';
import {report} from '../domain/report.js';
import {runGlyphChecks} from '../domain/glyph/checks.js';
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
  glyph(){runGlyphChecks();},
};

const ids=process.argv.length>2?process.argv.slice(2):Object.keys(checks);
for(const id of ids){
  if(!Object.hasOwn(checks,id))throw new Error(`未知流程：${id}`);
  checks[id]();
  console.log(`通过 ${id}`);
}
