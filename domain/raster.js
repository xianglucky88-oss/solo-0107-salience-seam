export function raster(width,height){return {width,height,data:new Uint8ClampedArray(width*height*4)};}
export function pixel(image,x,y){return image.data.subarray((y*image.width+x)*4,(y*image.width+x)*4+4);}
export function put(image,x,y,color){image.data.set(color,(y*image.width+x)*4);}
