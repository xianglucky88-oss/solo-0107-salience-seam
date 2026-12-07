import {readFileSync,writeFileSync} from 'node:fs';
import {decodePng,encodeIndexedPng,encodeRgbaPng} from './png.js';
import {loadOrder} from './workorder.js';
import {loadGrid} from './grid.js';
import {carveIndex,decodePreview} from './carve.js';
import {serialize} from './project.js';

// 全流程：解码输入 -> 工单校验 -> 约束裁幅 -> 索引 PNG + 项目文件；无解只落前件。
export function run(inputPng,orderFile,outPng,outProject,{previewOut}={}){
  const image=decodePng(readFileSync(inputPng));
  const orderText=readFileSync(orderFile,'utf8');
  const order=loadOrder(JSON.parse(orderText),loadGrid(image));
  const result=carveIndex(image,order);
  const project=serialize(result,orderText,inputPng);
  writeFileSync(outProject,JSON.stringify(project,null,2));
  if(!result.ok)return {result,project,written:{project:outProject}};
  writeFileSync(outPng,encodeIndexedPng(result.output.width,result.output.height,result.indices,result.slots));
  const written={png:outPng,project:outProject};
  if(previewOut){
    writeFileSync(previewOut,encodeRgbaPng(decodePreview(result)));
    written.preview=previewOut;
  }
  return {result,project,written};
}
