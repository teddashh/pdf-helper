import {bitmap,unpackAlpha} from "./imprint.mjs";

// Positions are fractions of the visible crop at the moment of drawing.
export function validateMarks(marks) {
  if (!Array.isArray(marks) || marks.length > 200) throw new Error("project");
  let budget=32000,pixels=2400000;
  return marks.map(({tool,points,angle,color,size,text,raster})=>{
    if (!["imprint","ink","highlight","box","ellipse","line","text"].includes(tool) ||
        !Array.isArray(points) || points.length%2 || points.length<2 ||
        (tool==="text" ? points.length!==2 || typeof text!=="string" || !text.trim() || text.length>250 :
          tool!=="ink" && points.length!==4) ||
        (budget-=points.length)<0 || !points.every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
        ![0,90,180,270].includes(angle) || !Number.isInteger(size) || size<1 || size>10 ||
        typeof color!=="string" || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error("project");
    if(tool==="imprint"){
      if(!raster || points[0]>=points[2] || points[1]>=points[3] ||
          (pixels-=raster.width*raster.height)<0) throw new Error("project");
      return {tool,points:[...points],angle,color,size,raster:unpackAlpha(raster)};
    }
    return {tool,points:[...points],angle,color,size,...(tool==="text"?{text}:{})};
  });
}

export function paintMarks(canvas, marks, angle) {
  if (!marks?.length) return;
  const ctx=canvas.getContext("2d");
  for(const m of marks){
    const rotation=(angle-m.angle+360)%360;
    const [w,h]=rotation%180 ? [canvas.height,canvas.width] : [canvas.width,canvas.height];
    ctx.save();
    ctx.translate(canvas.width/2,canvas.height/2);
    ctx.rotate(rotation*Math.PI/180);
    ctx.translate(-w/2,-h/2);
    ctx.strokeStyle=ctx.fillStyle=m.color;
    ctx.lineWidth=Math.max(w,h)*m.size/1000;
    ctx.lineCap=ctx.lineJoin="round";
    const p=m.points,x=p[0]*w,y=p[1]*h,dx=p[2]*w-x,dy=p[3]*h-y;
    ctx.beginPath();
    switch(m.tool){
      case "imprint":ctx.drawImage(bitmap(m),x,y,dx,dy);break;
      case "text":
        ctx.font="600 "+(Math.max(w,h)*(.012+.005*m.size))+"px sans-serif";
        ctx.textBaseline="top";
        ctx.fillText(m.text,x,y,Math.max(1,w-x));
        break;
      case "highlight":
        ctx.globalAlpha=.38;
        ctx.fillRect(x,y,dx,dy);
        break;
      case "box":ctx.strokeRect(x,y,dx,dy);break;
      case "ellipse":
        ctx.ellipse(x+dx/2,y+dy/2,Math.abs(dx)/2,Math.abs(dy)/2,0,0,2*Math.PI);
        ctx.stroke();
        break;
      default:
        ctx.moveTo(x,y);
        for(let i=0;i<p.length;i+=2) ctx.lineTo(p[i]*w,p[i+1]*h);
        ctx.stroke();
    }
    ctx.restore();
  }
}

// Keep original vectors and text. Only the transparent overlay is rasterized.
export async function stamp(output,copy,item,lib) {
  const {x,y,width:w,height:h}=copy.getCropBox();
  const angle=(copy.getRotation().angle%360+360)%360;
  const [width,height]=angle%180?[h,w]:[w,h];
  const scale=Math.min(4,2048/Math.max(width,height));
  const canvas=new OffscreenCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
  paintMarks(canvas,item.marks,item.angle);
  const png=await output.embedPng(await (await canvas.convertToBlob()).arrayBuffer());
  // Repeated copies may share a Contents array. Don't append to a sibling.
  const contents=copy.node.Contents();
  if(contents instanceof lib.PDFArray) copy.node.set(lib.PDFName.of("Contents"),contents.clone());
  copy.drawImage(png,{x:x+([90,180].includes(angle)?w:0),y:y+([180,270].includes(angle)?h:0),
    width,height,rotate:lib.degrees(angle)});
  canvas.width=canvas.height=1;
}
