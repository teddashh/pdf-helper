"use strict";

// The pad owns the strokes, independently of the options form (which is
// rebuilt when the calendar changes). Only the transparent bitmap is sent.
customElements.define("signature-pad", class extends HTMLElement {
  connectedCallback() {
    if (this.firstChild) return;
    const t = key => window.I18N?.t(key) ?? ({
      "ink.pad": ["Draw your signature here", "請在此手寫簽名"],
      "ink.weight": ["Stroke width", "筆觸粗細"],
      "ink.undo": ["Undo stroke", "復原一筆"],
      "ink.clear": ["Start over", "清除重寫"],
    })[key][document.documentElement.lang.startsWith("zh") ? 1 : 0];
    this.innerHTML = `
      <canvas width="1500" height="540"></canvas>
      <div class="form-row">
        <label><span></span> <input type="range" min="3" max="24" value="9"></label>
        <button type="button" class="btn ghost sm" disabled></button>
        <button type="button" class="btn ghost sm" disabled></button>
      </div>`;
    const canvas = this.querySelector("canvas");
    canvas.setAttribute("aria-label", t("ink.pad"));
    const ctx = canvas.getContext("2d");
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = "#1c2433";
    const weight = this.querySelector("input");
    this.querySelector("span").textContent = t("ink.weight");
    const [undo, clear] = this.querySelectorAll("button");
    undo.textContent = t("ink.undo");
    clear.textContent = t("ink.clear");
    const strokes = [];
    let active;
    function draw(stroke, from = 0) {
      ctx.lineWidth = stroke.width;
      const points = stroke.points;
      ctx.beginPath();
      ctx.moveTo(points[from].x, points[from].y);
      for (let i = from + 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      if (points.length === 1) ctx.lineTo(points[0].x + .01, points[0].y);
      ctx.stroke();
    }
    function update() {
      undo.disabled = clear.disabled = !strokes.length;
      canvas.toggleAttribute("data-ink", !!strokes.length);
    }
    function repaint() {
      active = null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const stroke of strokes) draw(stroke);
      update();
      thisPad.dispatchEvent(new Event("inkchange"));
    }
    const thisPad = this;
    undo.onclick = () => { strokes.pop(); repaint(); };
    clear.onclick = () => { strokes.length = 0; repaint(); };
    function point(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: (e.clientX - rect.left) * canvas.width / rect.width,
        y: (e.clientY - rect.top) * canvas.height / rect.height };
    }
    canvas.onpointerdown = e => {
      if (active || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const stroke = { width: weight.valueAsNumber, points: [point(e)] };
      active = { id: e.pointerId, stroke };
      strokes.push(stroke);
      draw(stroke);
      update();
    };
    canvas.onpointermove = e => {
      if (active?.id !== e.pointerId) return;
      const { stroke } = active;
      const from = stroke.points.length - 1;
      const samples = e.getCoalescedEvents?.();
      for (const sample of samples?.length ? samples : [e]) stroke.points.push(point(sample));
      draw(stroke, from);
    };
    canvas.onlostpointercapture = canvas.onpointercancel = canvas.onpointerup = e => {
      if (active?.id === e.pointerId) {
        active = null;
        this.dispatchEvent(new Event("inkchange"));
      }
    };
  }
});
