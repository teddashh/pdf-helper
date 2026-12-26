import {validateMarks} from "./marks.mjs";
// Selections are output positions. Source IDs and input page indices never change.
export const maxPages = 500;

export function parseRange(text, count) {
  const pages = new Set();
  for (const part of text.split(/[,，]/)) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) throw new RangeError("range");
    const first = Number(match[1]);
    const last = Number(match[2] ?? first);
    if (!first || last < first || last > count) throw new RangeError("range");
    for (let n = first; n <= last; n++) pages.add(n - 1);
  }
  return [...pages].sort((a,b) => a - b);
}

export class PagePlan {
  pages = [];
  selection = [];
  #past = [];
  #future = [];
  #sources = 0;
  get sourceIds() { return [...new Set(this.pages.map(p=>p.source))].sort((a,b)=>a-b); }
  // Adding a source drops redo and can evict the oldest undo entry.
  retainedSources(includeRedo = true) {
    const ids = new Set(this.sourceIds);
    const history = includeRedo ? [...this.#past,...this.#future] : this.#past.slice(-49);
    for (const snapshot of history) {
      for (const page of snapshot.pages) ids.add(page.source);
    }
    return ids;
  }

  get canUndo() { return this.#past.length > 0; }
  get canRedo() { return this.#future.length > 0; }

  static restore({pages,selection}, counts) {
    const plan = new PagePlan();
    if (!Array.isArray(pages) || !pages.length || pages.length > maxPages ||
        !Array.isArray(selection) || selection.length > pages.length) throw new Error("project");
    plan.pages = pages.map(item => {
      if (!item || !Number.isInteger(item.source) || item.source < 0 || item.source >= counts.length ||
          !Number.isInteger(item.index) || item.index < 0 || item.index >= counts[item.source] ||
          ![0,90,180,270].includes(item.angle)) throw new Error("project");
      if (item.chapter !== undefined && (typeof item.chapter !== "string" || item.chapter.length > 120)) throw new Error("project");
      return {source:item.source,index:item.index,angle:item.angle,...(item.marks ? {marks:validateMarks(item.marks)} : {}),...(item.chapter ? {chapter:item.chapter} : {})};
    });
    if (plan.sourceIds.length !== counts.length) throw new Error("project");
    plan.#sources = counts.length;
    plan.select(selection);
    return plan;
  }

  #save(stack) {
    stack.push({pages: this.pages, selection: this.selection});
    if (stack.length > 50) stack.shift();
  }

  history(step) {
    const [from, to] = step < 0 ? [this.#past, this.#future] : [this.#future, this.#past];
    if (!from.length) return;
    this.#save(to);
    const previous = from.pop();
    this.pages = previous.pages;
    this.selection = previous.selection;
  }

  #commit(pages, selection) {
    if (pages.length > maxPages) throw new RangeError("limit");
    if (!pages.length) throw new RangeError("last");
    if (pages.some(p=>p.marks) && new TextEncoder().encode(JSON.stringify(pages)).length>470*1024)
      throw new RangeError("limit");
    if (this.pages.length) this.#save(this.#past);
    this.#future = [];
    this.pages = pages;
    this.selection = selection;
  }

  add(counts) {
    if (!counts.length || counts.some(n => !Number.isInteger(n) || n < 1 || n > maxPages)) throw new RangeError("limit");
    const added = counts.flatMap((count, i) => Array.from({length: count}, (_, index) =>
      ({source: this.#sources + i, index, angle: 0})));
    this.#commit(this.pages.concat(added), [this.pages.length]);
    this.#sources += counts.length;
  }

  /** @param {number[]} indices */
  select(indices) {
    if (indices.some(i => !Number.isInteger(i) || !this.pages[i])) throw new RangeError("range");
    this.selection = [...new Set(indices)].sort((a,b) => a - b);
  }

  move(before) {
    if (!Number.isInteger(before) || before < 0 || before > this.pages.length) throw new RangeError("range");
    const chosen = new Set(this.selection);
    const remaining = this.pages.filter((_, i) => !chosen.has(i));
    const at = before - this.selection.filter(i => i < before).length;
    remaining.splice(at, 0, ...this.selection.map(i => this.pages[i]));
    if (remaining.some((page, i) => page !== this.pages[i])) {
      this.#commit(remaining, this.selection.map((_, i) => at + i));
    }
  }

  markup(at,marks) {
    if (!this.pages[at]) throw new RangeError("page");
    const pages=this.pages.slice();
    pages[at]={...pages[at],marks:marks.length ? validateMarks(marks) : undefined};
    this.#commit(pages,[at]);
  }

  chapter(value) {
    const title = value.trim();
    if (this.selection.length !== 1 || title.length > 120) throw new RangeError("chapter");
    const at = this.selection[0];
    if ((this.pages[at].chapter || "") === title) return;
    const pages = this.pages.slice();
    pages[at] = {...pages[at],chapter:title};
    this.#commit(pages,this.selection);
  }

  edit(action) {
    const selected = this.selection;
    if (action === "weave" || action === "weave-reverse") {
      const ids = this.sourceIds;
      if (ids.length !== 2) throw new RangeError("stacks");
      const [front,back] = ids.map(id => this.pages.filter(p=>p.source === id));
      if (front.length < back.length || front.length > back.length+1) throw new RangeError("stacks");
      if (action === "weave-reverse") back.reverse();
      const merged = front.flatMap((p,i)=> back[i] ? [p,back[i]] : [p]);
      const chosen = new Set(selected.map(i => this.pages[i]));
      return this.#commit(merged,merged.flatMap((p,i) => chosen.has(p) ? [i] : []));
    }
    if (!selected.length) return;
    const last = selected.at(-1);
    const set = new Set(selected);
    const pages = this.pages.slice();
    switch (action) {
      case "delete":
        return this.#commit(pages.filter((_, i) => !set.has(i)), [Math.min(selected[0], pages.length - set.size - 1)]);
      case "copy":
        pages.splice(last + 1, 0, ...selected.map(i => ({...pages[i]})));
        return this.#commit(pages, selected.map((_, i) => last + 1 + i));
      case "reverse":
        selected.forEach((index, i) => { pages[index] = this.pages[selected.at(-1-i)]; });
        break;
      case "left":
      case "turn":
        for (const i of selected) pages[i] = {...pages[i], angle:(pages[i].angle + (action === "left" ? 270 : 90)) % 360};
        break;
      default: throw new RangeError("operation");
    }
    this.#commit(pages, selected);
  }
}

// Each pair is one printable side. Padding follows the last reading page.
export function bookletPairs(count, right) {
  const padded = Math.ceil(count/4) * 4;
  return Array.from({length:padded/2}, (_,side) => {
    const pair = [padded-1-side,side].map(i => i < count ? i : null);
    return (side % 2 === 1) !== right ? pair.reverse() : pair;
  });
}

export const papers = {a4:[595.28,841.89],a3:[841.89,1190.55],letter:[612,792],legal:[612,1008]};
export const handouts = {2:[2,1],4:[2,2],6:[3,2],9:[3,3]};

export function sheetPlan(count, layout) {
  const [size,style,extra] = layout.split("-");
  const booklet = style === "left" || style === "right";
  if (!Number.isInteger(count) || count < 1 || count > maxPages || extra !== undefined ||
      !Object.hasOwn(papers,size) || (!booklet && !Object.hasOwn(handouts,style))) throw new RangeError("layout");
  const [columns,rows] = booklet ? [2,1] : handouts[style];
  const [short,long] = papers[size];
  const [width,height] = columns > rows ? [long,short] : [short,long];
  const cells = columns*rows;
  const slots = booklet ? bookletPairs(count,style==="right") :
    Array.from({length:Math.ceil(count/cells)},(_,i)=>Array.from({length:cells},(_,j)=>
      i*cells+j < count ? i*cells+j : null));
  return {columns,rows,width,height,booklet,slots};
}
