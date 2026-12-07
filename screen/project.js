import {rgbHex} from './grid.js';

// 重开可查块、解码色和原坐标：把类型化数组与调色板完整落盘。
export function serialize(result,orderText,inputName){
  if(result.ok){
    return {
      kind:'screen-index-project',version:1,status:'solved',input:inputName,
      orderText,
      inputSize:result.input,outputSize:result.output,
      indices:Array.from(result.indices),
      palette:result.slots.map((rgb,slot)=>({slot,rgb:rgbHex((rgb[0]<<16)|(rgb[1]<<8)|rgb[2]),alpha:slot===0?0:255})),
      slotByHardware:result.slotByHc.map(([hc,slot])=>({hardware:rgbHex(result.order.hardware[hc]),hardwareIndex:hc,slot})),
      usedHardware:result.usedHardware.map(hc=>rgbHex(result.order.hardware[hc])),
      costs:{assignment:result.assignCost,seam:result.seamCost,costCap:result.costCap,cutCostCap:result.cutCostCap},
      seams:result.seams,
      provenance:result.provenance,
      search:result.search,exact:result.exact,
    };
  }
  return {
    kind:'screen-index-project',version:1,status:'no_solution',input:inputName,orderText,
    reason:result.reason,detail:result.detail,antecedent:result.antecedent,search:result.search,
  };
}
export function deserialize(text){
  const p=JSON.parse(text);
  if(p.kind!=='screen-index-project')throw new Error('不是本工具的项目文件。');
  if(p.status==='solved'){
    p.indices=Uint8Array.from(p.indices);
    p.slots=p.palette.map(e=>[parseInt(e.rgb,16)>>16&255,parseInt(e.rgb,16)>>8&255,parseInt(e.rgb,16)&255]);
    // 适配 readback/decodePreview 的运行时形态。
    return {
      ok:true,output:p.outputSize,indices:p.indices,slots:p.slots,provenance:p.provenance,project:p,
    };
  }
  return {ok:false,project:p};
}
