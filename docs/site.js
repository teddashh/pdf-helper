import {bookletPairs} from "./studio/plan.mjs";
const byId = id => document.getElementById(id);
// Reuse the square samples for the picker, independent of the current shape.
// Build before gathering translated labels so switching language keeps focus.
const facePicker = byId("seal-face");
const samples = document.createElement("div");
samples.className = "seal-faces";
samples.setAttribute("role", "group");
samples.setAttribute("aria-labelledby", "seal-heading");
for (const option of facePicker.options) {
  const button = document.createElement("button");
  button.type = "button";
  button.value = option.value;
  button.setAttribute("aria-pressed", String(option.selected));
  const image = document.createElement("img");
  image.src = `seals/${option.value}-square-red.webp`;
  image.alt = "";
  const label = document.createElement("span");
  label.textContent = option.textContent.split(" · ").at(-1);
  label.dataset.zh = option.dataset.zh.split("・").at(-1);
  button.append(image, label);
  button.onclick = () => {
    facePicker.value = option.value;
    compareSeals();
  };
  samples.append(button);
}
document.querySelector(".seal-actions").before(samples);
const labels = [...document.querySelectorAll(".appbar [data-zh], .wrap [data-zh]")];
for (const label of labels) label.dataset.en = label.textContent;
let lang = navigator.language.startsWith("zh") ? "zh" : "en";
let entries = [];

function booklet() {
  const pages = byId("pages").valueAsNumber;
  const valid = Number.isInteger(pages) && pages > 0 && pages <= 2000;
  const padded = Math.ceil(pages / 4) * 4;
  const pair = valid ? bookletPairs(pages,byId("binding").value === "right").slice(0,2).flat() : [];
  document.querySelectorAll(".pair b").forEach((el, i) => {
    el.classList.toggle("blank", pair[i] == null);
    el.textContent = !valid ? "–" : pair[i] != null ? pair[i]+1 : lang === "zh" ? "空白" : "Blank";
  });
  const summary = lang === "zh" ? `共 ${padded / 4} 張紙，補 ${padded - pages} 頁空白` :
    `Sheets: ${padded / 4} · Blank pages: ${padded - pages}`;
  byId("summary").textContent = valid ? summary : lang === "zh" ? "請輸入 1 到 2,000 的整數" : "Enter a whole number from 1 to 2,000";
}
function search() {
  const query = byId("search").value.trim().toLowerCase();
  const matches = entries.filter(t => [t.id,t.en,t.zh,t.desc.en,t.desc.zh,t.group.en,t.group.zh]
    .some(value => value.toLowerCase().includes(query)));
  byId("count").textContent = matches.length + " / " + entries.length;
  byId("empty").hidden = matches.length !== 0;
  byId("results").replaceChildren(...matches.map(tool => {
    const card = document.createElement("article");
    card.className = "card";
    for (const [tag, value] of [["small", tool.group[lang] + " · " + tool.id], ["h3", tool[lang]], ["p", tool.desc[lang]]]) {
      const field = document.createElement(tag);
      field.textContent = value;
      card.append(field);
    }
    return card;
  }));
}
function render() {
  document.documentElement.lang = lang === "zh" ? "zh-Hant" : "en";
  byId("lang").textContent = lang === "zh" ? "English" : "繁體中文";
  for (const label of labels) label.textContent = label.dataset[lang];
  byId("install").href = "https://github.com/teddashh/pdf-helper" +
    (lang === "zh" ? "/blob/main/README.zh-TW.md#安裝" : "#installation");
  booklet();
  search();
}
byId("lang").onclick = () => { lang = lang === "en" ? "zh" : "en"; render(); };
byId("search").oninput = search;
byId("pages").oninput = booklet;
byId("binding").onchange = booklet;
fetch("catalogue.json").then(r => r.json()).then(data => {
  entries = data;
  render();
}).catch(() => {
  byId("empty").hidden = false;
  byId("empty").textContent = "Reload to retry · 請重新載入目錄";
});
render();

// These are fixed, downsampled impressions from the installed seal generator.
function compareSeals() {
  const face = facePicker.value;
  for (const button of samples.children) button.setAttribute("aria-pressed", String(button.value === face));
  const shape = document.querySelector('input[name="seal-shape"]:checked').value;
  const images = document.querySelectorAll(".impressions img");
  images[0].src = `seals/${face}-${shape}-white.webp`;
  images[1].src = `seals/${face}-${shape}-red.webp`;
}
document.querySelector(".seal-controls").addEventListener("change", compareSeals);
