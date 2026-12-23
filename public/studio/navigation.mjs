// Resolve navigation before severing source references. Keep only the first
// output occurrence of a destination, never the original page object.
export function navigation(doc, indices, lib) {
  const {PDFDict, PDFArray, PDFName, PDFNumber, PDFNull} = lib;
  const key = PDFName.of;
  const field = (obj,name) => obj instanceof PDFDict ? obj.lookup(key(name)) : undefined;
  const pages = doc.getPages();
  const targets = new Map();
  indices.forEach((index,i)=>{
    const ref = pages[index].ref;
    if (!targets.has(ref)) targets.set(ref,i);
  });
  const names = new Map();
  const seen = new Set();
  function readNames(node,depth = 0) {
    if (!(node instanceof PDFDict) || seen.has(node) || depth > 32 || seen.size >= 4096) return;
    seen.add(node);
    const entries = field(node,"Names");
    if (entries instanceof PDFArray) {
      for (let i=0;i+1<entries.size();i+=2) {
        const name = entries.lookup(i)?.decodeText?.();
        if (name) names.set(name,entries.lookup(i+1));
      }
    }
    const kids = field(node,"Kids");
    if (kids instanceof PDFArray) {
      for (let i=0;i<kids.size();i++) readNames(kids.lookup(i),depth+1);
    }
  }
  readNames(field(field(doc.catalog,"Names"),"Dests"));
  function destination(node) {
    const action = field(node,"A");
    let dest = field(node,"Dest") ?? (field(action,"S")===key("GoTo") ? field(action,"D") : null);
    if (dest?.decodeText) {
      const name = dest.decodeText();
      dest = names.get(name) ?? field(field(doc.catalog,"Dests"),name);
    }
    if (dest instanceof PDFDict) dest = field(dest,"D");
    if (!(dest instanceof PDFArray)) return;
    const slot = targets.get(dest.get(0));
    if (slot === undefined) return;
    const mode = dest.lookup(1);
    const counts = {XYZ:3,Fit:0,FitH:1,FitV:1,FitR:4,FitB:0,FitBH:1,FitBV:1};
    const kind = mode instanceof PDFName ? mode.decodeText() : "";
    const args = [];
    if (Object.hasOwn(counts,kind) && dest.size()===2+counts[kind]) {
      for (let i=2;i<dest.size();i++) {
        const arg = dest.lookup(i);
        args.push(arg instanceof PDFNumber ? arg.asNumber() : PDFNull);
      }
      return {slot,view:[kind,...args]};
    }
    return {slot,view:["Fit"]};
  }

  const links = new Map();
  function detach(notes) {
    for (let i=(notes?.size() ?? 0)-1;i>=0;i--) {
      const note = notes.lookup(i);
      if (!(note instanceof PDFDict)) { notes.remove(i); continue; }
      note.delete(key("P"));
      note.delete(key("AA"));
      const action = field(note,"A");
      if (note.has(key("Dest")) || field(action,"S")===key("GoTo")) {
        const dest = destination(note);
        if (!dest) { notes.remove(i); continue; }
        links.set(note,dest);
        note.delete(key("Dest"));
        note.delete(key("A"));
      } else if (action) {
        const uri = field(action,"URI")?.decodeText?.();
        if (field(action,"S")===key("URI") && /^(https?:\/\/|mailto:)/i.test(uri)) {
          action.delete(key("Next"));
        } else if (field(note,"Subtype")===key("Link")) notes.remove(i);
        else note.delete(key("A"));
      }
    }
  }
  function reconnect(group, context) {
    group.forEach((page,i)=>{
      const original = pages[indices[i]].node.Annots();
      const notes = page.node.Annots();
      for (let j=0;j<(original?.size() ?? 0);j++) {
        const dest = links.get(original.lookup(j));
        if (dest) notes.lookup(j).set(key("Dest"),context.obj([group[dest.slot].ref,...dest.view]));
      }
    });
  }
  // Broken PDFs can link back to a parent or a previous sibling.
  const visited = new Set();
  function outline(positions, node = field(field(doc.catalog,"Outlines"),"First"), depth = 0) {
    const rows = [];
    while (node instanceof PDFDict && !visited.has(node) && visited.size < 4096 && depth < 32) {
      visited.add(node);
      const child = field(node,"First");
      const children = child ? outline(positions,child,depth+1) : [];
      const dest = destination(node);
      const title = field(node,"Title")?.decodeText?.();
      if (title && dest) rows.push({title,at:positions[dest.slot],view:dest.view,children});
      else rows.push(...children);
      node = field(node,"Next");
    }
    return rows;
  }
  return {detach,reconnect,outline};
}

// Rebuild the navigation tree from scalar titles and new page destinations.
// No outline dictionaries or actions from the input are copied.
export function writeOutline(output, pages, rows, lib) {
  if (!rows.length) return;
  const ctx = output.context;
  const key = lib.PDFName.of;
  const root = ctx.register(ctx.obj({Type:"Outlines"}));
  function write(parent, entries) {
    const refs = entries.map(({title,at,view})=>ctx.register(ctx.obj({
      Parent:parent, Title:lib.PDFHexString.fromText(title), Dest:[pages[at].ref,...view]
    })));
    let count = entries.length;
    refs.forEach((ref,i)=>{
      const obj = ctx.lookup(ref);
      if (i) obj.set(key("Prev"),refs[i-1]);
      if (i+1<refs.length) obj.set(key("Next"),refs[i+1]);
      if (entries[i].children.length) count += write(ref,entries[i].children);
    });
    const obj = ctx.lookup(parent);
    obj.set(key("First"),refs[0]);
    obj.set(key("Last"),refs.at(-1));
    obj.set(key("Count"),lib.PDFNumber.of(count));
    return count;
  }
  write(root,rows);
  output.catalog.set(key("Outlines"),root);
}
