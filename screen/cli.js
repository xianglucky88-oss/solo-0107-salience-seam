#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {deserialize} from './project.js';
import {readback,decodePreview} from './carve.js';
import {run} from './run.js';

function help(){
  console.log(`屏控索引裁幅
  carve <input.png> <order.json> <out.png> <out.project.json> [--preview p.png]
  readback <project.json> <x> <y>      重开查询：块、解码色、原坐标
  info <project.json>                  项目摘要（含无解前件原因）`);
}
const [,,cmd,...args]=process.argv;
try{
  if(cmd==='carve'){
    const previewAt=args.indexOf('--preview');
    const previewOut=previewAt>=0?args[previewAt+1]:null;
    const pos=args.filter((_,i)=>previewAt<0||(i!==previewAt&&i!==previewAt+1));
    if(pos.length<4)throw new Error('carve 需要 4 个位置参数。');
    const {result,written}=run(pos[0],pos[1],pos[2],pos[3],{previewOut});
    for(const [k,v] of Object.entries(written))console.log(`写出 ${k}: ${v}`);
    if(!result.ok){console.log(`无解：${result.reason} — ${result.detail}`);process.exitCode=2;}
    else console.log(`完成 ${result.input.width}x${result.input.height} -> ${result.output.width}x${result.output.height}，保留代价 ${result.assignCost}（上限 ${result.costCap}），逐刀代价 ${result.seamCost}（上限 ${result.cutCostCap}），精确=${result.exact}`);
  }else if(cmd==='readback'){
    const [file,x,y]=args;
    const r=deserialize(readFileSync(file,'utf8'));
    if(!r.ok)throw new Error('该项目为无解前件，无成品像素可查。');
    console.log(JSON.stringify(readback(r,Number(x),Number(y)),null,2));
  }else if(cmd==='info'){
    const p=deserialize(readFileSync(args[0],'utf8'));
    console.log(JSON.stringify(p.project,null,2));
  }else help();
}catch(err){console.error(`错误：${err.message}`);process.exitCode=1;}
