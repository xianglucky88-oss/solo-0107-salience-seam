import {demo} from './domain/demo.js';
import {plan} from './domain/plan.js';
import {stroke} from './domain/brush.js';
import {protection} from './domain/mask.js';
import {bindBrush} from './ui/brush-control.js';
import {pixel} from './ui/pointer.js';
import {openImage,paint,saveImage} from './ui/raster-io.js';
import {drawInput} from './ui/overlay.js';
import {parameters} from './ui/parameters.js';
import {readback} from './ui/readback.js';
import {writeMap} from './ui/exports.js';
import {handle,show} from './ui/notice.js';
import {bindBayer} from './ui/bayer-io.js';
const $=id=>document.getElementById(id), form=$('target'), notice=$('notice'), output=$('output');
let image,mask,result;
function invalidate(){result=null;paint(output,image);$('readback').replaceChildren();$('save').disabled=$('report').disabled=true;}
function load(next){({image,mask}=next);form.elements.width.value=Math.max(2,image.width-32);form.elements.height.value=image.height;drawInput($('source'),image,mask);invalidate();show(notice,'就绪。');}
bindBrush($('source'),(from,to)=>{mask=stroke(mask,image.width,image.height,from,to,Number($('radius').value),!$('erase').checked);drawInput($('source'),image,mask);if(result)invalidate();});
$('open').onchange=handle(notice,async event=>{const image=await openImage(event.target.files[0],384,384);if(image.width<2||image.height<2)throw new Error('宽高至少为 2 像素。');load({image,mask:protection(image.width,image.height)});});
$('demo').onclick=()=>load(demo());
$('clear').onclick=()=>{mask=protection(image.width,image.height);drawInput($('source'),image,mask);invalidate();};
form.oninput=invalidate;
form.onsubmit=handle(notice,event=>{event.preventDefault();result=plan(image,mask,parameters(form,image));paint(output,result.image);$('save').disabled=$('report').disabled=false;
  show(notice,`${result.image.width} × ${result.image.height}，已裁 ${result.records.length} 条${result.blocked?'。保护区挡住了剩余路径。':'。'}`);});
output.onclick=event=>{if(result)readback($('readback'),result,image,...pixel(event,output));};
$('save').onclick=()=>saveImage(output,'留形裁幅.png');$('report').onclick=()=>writeMap(image,result);
bindBayer({
  loadButton: $('bayer-load'),
  runButton: $('bayer-run'),
  saveButton: $('bayer-save'),
  sourceCanvas: $('bayer-source'),
  outputCanvas: $('bayer-output'),
  notice,
  show,
});
load(demo());
