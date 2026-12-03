export function luma(data,i){
  const alpha=data[i+3]/255;
  return ((0.2126*data[i]+0.7152*data[i+1]+0.0722*data[i+2])*alpha+120*(1-alpha));
}
