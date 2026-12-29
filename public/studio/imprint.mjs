// A monochrome alpha mask. Each byte holds opacity (high nibble) and
// run length minus one. Saved projects never need a URL, font or image codec.
export function packAlpha(pixels) {
  let runs="",last=-1,count=0;
  for(let i=3;i<pixels.length;i+=4){
    const value=Math.round(pixels[i]/17);
    if(last!==value || count===16){
      if(count) runs+=String.fromCharCode(last*16+count-1);
      last=value;
      count=0;
    }
    count++;
  }
  return btoa(runs+String.fromCharCode(last*16+count-1));
}

export function unpackAlpha({width,height,runs},output=null,rgb=null) {
  const area=width*height;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
    width>640||height>640||typeof runs!=="string"||runs.length>4*Math.ceil(area/3))
    throw new Error("project");
  let raw;
  try { raw=atob(runs); } catch { throw new Error("project"); }
  let at=0,ink=false;
  for(let i=0;i<raw.length;i++){
    const byte=raw.charCodeAt(i);
    const end=at+(byte&15)+1;
    if(end>area) throw new Error("project");
    const alpha=(byte>>4)*17;
    if(alpha) ink=true;
    if(output && alpha){
      for(;at<end;at++){
        output[4*at]=rgb[0];
        output[4*at+1]=rgb[1];
        output[4*at+2]=rgb[2];
        output[4*at+3]=alpha;
      }
    }
    at=end;
  }
  if(at!==area || !ink) throw new Error("project");
  return {width,height,runs};
}

export function makeRaster(source) {
  const scale=Math.min(1,(source.width>source.height*1.5?640:416)/Math.max(source.width,source.height));
  const width=Math.max(1,Math.round(source.width*scale)),height=Math.max(1,Math.round(source.height*scale));
  const ctx=new OffscreenCanvas(width,height).getContext("2d");
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(source,0,0,width,height);
  return {width,height,runs:packAlpha(ctx.getImageData(0,0,width,height).data)};
}

// The same raster survives a drag and each undo step. Release with the layer.
const bitmaps=new WeakMap();
export function bitmap({raster,color}) {
  const cached=bitmaps.get(raster);
  if(cached?.color===color) return cached.canvas;
  const {width,height}=raster;
  const canvas=new OffscreenCanvas(width,height);
  const ctx=canvas.getContext("2d");
  const data=ctx.createImageData(width,height);
  unpackAlpha(raster,data.data,color.slice(1).match(/../g).map(v=>parseInt(v,16)));
  ctx.putImageData(data,0,0);
  bitmaps.set(raster,{color,canvas});
  return canvas;
}
