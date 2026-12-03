export function target(source,value){
  if(!Number.isInteger(value.width)||!Number.isInteger(value.height)||value.width<2||value.height<2||value.width>source.width||value.height>source.height)
    throw new Error('目标宽高须为至少 2 且不大于原尺寸的整数。');
  if(source.width-value.width+source.height-value.height>96)throw new Error('单次最多裁去 96 条像素线。');
  return value;
}
