// Kodak A-61599. Measure inward from the leading edge so Patch 3 (the reverse
// of Patch T) does not create false starts. Keep candidates for human review.
const strip = [1,1,2.5,1,1,1,2.5];

function trace(data,start,stride,depth) {
  let run = 0;
  const lengths = [];
  for (let i=0;i<depth;i++){
    const p = 4*(start+i*stride);
    const black = data[p]+data[p+1]+data[p+2]<384;
    if (black===!(lengths.length%2)) run++;
    else if (run) {
      lengths.push(run);
      if (lengths.length===strip.length) {
        const total = lengths.reduce((a,b)=>a+b);
        const unit = total/10;
        if (unit>=3 && lengths.every((width,j)=>Math.abs(width/unit-strip[j])<=0.48)) return i-total;
        lengths.splice(0,2);
      }
      run=1;
    }
  }
  return -1;
}

export function hasPatch({data,width,height}) {
  for (const [across,depth,origin,step,stride] of [
    [width,height,0,1,width],[width,height,width*(height-1),1,-width],
    [height,width,0,width,1],[height,width,width-1,width,-1]
  ]) {
    let last=-1,streak=0;
    for(let line=1;line<80;line++) {
      const at=origin+Math.floor(across*line/80)*step;
      const pos=trace(data,at,stride,Math.floor(depth/3));
      if (pos<0) streak=0;
      else streak=streak && Math.abs(pos-last)<=depth/100 ? streak+1 : 1;
      if (streak>=8) return true;
      last=pos;
    }
  }
  return false;
}

// The marker itself contains no document text or customer identifiers.
export async function separatorSheet() {
  const {PDFDocument}=await import(new URL("vendor/pdf-lib.min.mjs",import.meta.url).href);
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([595,842]);
  const {width,height}=page.getSize();
  const narrow=72*0.08;
  let inset=42;
  strip.forEach((units,i)=>{
    const bar=units*narrow;
    if (i%2===0) {
      for(const y of [inset,height-inset-bar]) page.drawRectangle({x:120,y,width:width-240,height:bar});
      for(const x of [inset,width-inset-bar]) page.drawRectangle({x,y:120,width:bar,height:height-240});
    }
    inset+=bar;
  });
  page.drawText("PATCH T",{x:212,y:415,size:36});
  page.drawText("PDF Helper   /   Document separator",{x:166,y:380,size:15});
  const bytes=await pdf.save();
  return new Blob([bytes],{type:"application/pdf"});
}
