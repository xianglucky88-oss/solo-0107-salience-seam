export function backdrop(width,x,y){
  const wave=Math.sin(x*0.04+y*0.016)*Math.sin(y*0.06-x*0.011);
  const ridge=60+14*Math.cos(x*0.046)+7*Math.sin(x*0.2);
  return y<ridge?[175+18*wave,187+21*wave,176+25*wave,255]:[87+60*x/width+16*wave,111+18*wave,87+13*wave,255];
}
