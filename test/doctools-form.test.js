"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const form = (payload) => runWorker("pdf_form.py", payload);

let work;
let FORM;
let FLAT;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-form-"));
  FORM = { path: path.join(work, "claim.pdf"), name: "claim.pdf", kind: "pdf" };
  FLAT = { path: path.join(work, "plain.pdf"), name: "plain.pdf", kind: "pdf" };
  await probe({ op: "make_form", path: FORM.path });
  await probe({ op: "make", path: FLAT.path, pages: 1, label: "page " });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section`);
  return found;
}

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

function field(report, name) {
  const row = section(report, "The fields").rows.find((r) => r[0] === name);
  assert.ok(row, `expected a field called "${name}"`);
  return cell(row[2]);
}

async function fill(options = {}, input = FORM) {
  const out = outDir("form");
  const result = await form({ op: "fill", outDir: out, inputs: [input], options });
  const read = await probe({ op: "form_fields", path: result.files[0].path });
  return { result, read };
}

test("a PDF with no form fields is refused with a reason", async () => {
  await assert.rejects(fill({}, FLAT), /no form fields/);
});

test("running with nothing to fill lists the fields and says what to do next", async () => {
  const { result } = await fill();
  assert.equal(pair(result.report, "Result", "Fields in the form"), "4");
  assert.equal(pair(result.report, "Result", "Fields filled in"), "0");
  const names = section(result.report, "The fields").rows.map((r) => r[0]);
  assert.deepEqual(names, ["name", "company", "agreed", "dept"]);
  assert.match(cell(section(result.report, "Next").text), /run it again/);
  // An untouched box reports the state name from the PDF, "Off", rather than
  // the boolean one this tool has set; the reader should not see either.
  assert.equal(field(result.report, "agreed"), "not ticked");
});

test("filling something in drops the what-to-do-next note", async () => {
  const { result } = await fill({ values: ["name = Alex"] });
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "Next"),
    false
  );
});

test("text fields take what they are given, Chinese included", async () => {
  const { result, read } = await fill({ values: ["name = 王小明", "company = 測試文件"] });
  assert.equal(pair(result.report, "Result", "Fields filled in"), "2");
  assert.equal(field(result.report, "name"), "王小明");
  assert.equal(read.fields.find((f) => f.name === "company").value, "測試文件");
});

test("a tick box takes yes or no, in either language", async () => {
  const ticked = await fill({ values: ["agreed = yes"] });
  assert.equal(field(ticked.result.report, "agreed"), "ticked");
  const chinese = await fill({ values: ["agreed = 是"] });
  assert.equal(field(chinese.result.report, "agreed"), "ticked");
  const off = await fill({ values: ["agreed = no"] });
  assert.equal(field(off.result.report, "agreed"), "not ticked");
});

test("a tick box refuses a value that is neither yes nor no", async () => {
  await assert.rejects(fill({ values: ["agreed = maybe"] }), /takes yes or no/);
});

test("a drop-down accepts one of its own options", async () => {
  const { result } = await fill({ values: ["dept = 會計部"] });
  assert.equal(field(result.report, "dept"), "會計部");
});

test("a drop-down refuses an option it does not have and says what it offers", async () => {
  await assert.rejects(fill({ values: ["dept = Marketing"] }), /it offers: Sales, Finance, 會計部/);
});

test("a field name that is not in the form is an error, not a quiet skip", async () => {
  await assert.rejects(fill({ values: ["nmae = Alex"] }), /no field called nmae/);
});

test("a line that is not 'field = value' is refused", async () => {
  await assert.rejects(fill({ values: ["just some text"] }), /is not a 'field = value' line/);
});

test("the full-width punctuation a Chinese keyboard produces is accepted", async () => {
  const { result } = await fill({ values: ["name＝王小明", "company：測試文件"] });
  assert.equal(field(result.report, "name"), "王小明");
  assert.equal(field(result.report, "company"), "測試文件");
});

test("locking the answers turns the fields into ordinary page content", async () => {
  const { result, read } = await fill({ values: ["name = 王小明", "agreed = yes"], flatten: true });
  assert.equal(pair(result.report, "Result", "Still a form"), "no");
  assert.equal(read.isForm, false);
  assert.equal(read.fields.length, 0);
  // The answer is still on the page, just no longer editable.
  assert.match(read.text, /王小明/);
});

test("without locking it stays a form that can be filled in again", async () => {
  const { result, read } = await fill({ values: ["name = Alex"] });
  assert.equal(pair(result.report, "Result", "Still a form"), "yes");
  assert.equal(read.isForm, true);
  assert.equal(read.fields.length, 4);
});

test("the output name says whether the answers were locked", async () => {
  const filled = await fill({ values: ["name = Alex"] });
  assert.equal(filled.result.files[0].name, "claim_filled.pdf");
  const locked = await fill({ values: ["name = Alex"], flatten: true });
  assert.equal(locked.result.files[0].name, "claim_flat.pdf");
  const named = await fill({ values: ["name = Alex"], outputName: "submission.docx" });
  assert.equal(named.result.files[0].name, "submission.pdf");
});

function batch(data, options = {}, kind = "csv") {
  const out = outDir("batch");
  const file = { path: path.join(out, "data.bin"), name: "data." + kind, kind };
  fs.writeFileSync(file.path, data);
  return form({ op:"fill",inputs:[file,FORM],outDir:out,options });
}

test("CSV imports discover the mapping, check every record and preview one PDF by default", async () => {
  const {files, report} = await batch("\uFEFF姓名,company,agreed\r\n王小明,0012,yes\r\nAlex,B,bad\r\n", { mapping: ["name=姓名"] });
  assert.equal(files.length,1);
  assert.match(files[0].name,/preview-001.pdf/);
  const read=await probe({op:"form_fields",path:files[0].path});
  assert.equal(read.fields.find(f=>f.name==="company").value,"0012");
  assert.equal(read.fields.find(f=>f.name==="name").value,"王小明");
  assert.equal(section(report,"Field mapping").rows[0][1],"姓名");
  assert.equal(section(report,"Records").rows.length,2);
  assert.match(section(report,"Records").rows[1][1].en,/agreed/);
  assert.doesNotMatch(JSON.stringify(report),/王小明|Alex|0012/);
});

test("bulk JSON opens the same blank template for each row, ZIP entries never share answers", async () => {
  const rows=JSON.stringify([{name:"A, Jane",company:"First",agreed:true},{name:"王小明",company:"",agreed:false}]);
  const {files}=await batch(rows,{batch:"zip",outputName:"patients.pdf"},"json");
  assert.equal(files.length,1);
  assert.equal(files[0].name,"patients.zip");
  const {resolvePython}=require("../lib/doctools/python");
  const raw=require("node:child_process").execFileSync(resolvePython(),["-c",`
import json,sys,zipfile,pymupdf as pdf
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None and z.namelist()==["form-001.pdf","form-002.pdf"]
    rows=[]
    for n in z.namelist():
        with pdf.open(stream=z.read(n),filetype='pdf') as doc:
            rows.append({w.field_name:w.field_value for w in doc[0].widgets()})
    print(json.dumps(rows))
`,files[0].path]);
  const [first,second]=JSON.parse(raw);
  assert.equal(first.name,"A, Jane");
  assert.equal(first.company,"First");
  assert.equal(second.name,"王小明");
  assert.ok(!second.company);
  assert.equal(second.agreed,"Off");
});

test("batch ZIP fails closed on invalid rows and does not publish a partial archive",async ()=>{
  const {files,report}=await batch("name,dept\nA,Sales\nB,mistake\nC\n",{batch:"zip"});
  assert.deepEqual(files,[]);
  assert.equal(section(report,"Records").rows.length,3);
  assert.match(section(report,"Records").rows[1][1].en,/dept/);
  assert.match(section(report,"Records").rows[2][1].en,/column/);
});

test("unmapped headers trigger field discovery, duplicate columns and nested objects are refused",async ()=>{
  const r=await batch("Person\nAlex\n");
  assert.deepEqual(r.files,[]);
  assert.equal(section(r.report,"Field mapping").rows.length,4);
  await assert.rejects(batch("name,name\nA,B\n"),/duplicate/);
  await assert.rejects(batch('[{"name":"A","name":"B"}]',{},"json"),/duplicate/);
  await assert.rejects(batch('[{"name":{"id":"X"}}]',{},"json"),/scalar/);
  await assert.rejects(batch("name\nA\n",{mapping:["name=missing"]}),/mapping/);
  await assert.rejects(batch("name\n"+"A\n".repeat(251)),/250/);
});

test("CSV quotes, empty optional values and explicit row previews survive flattening",async ()=>{
  const {files}=await batch('name,company\r\nFirst,A\r\n"Wang, Ja",\r\n',{previewRow:2,flatten:true});
  const read=await probe({op:"form_fields",path:files[0].path});
  assert.equal(read.isForm,false);
  assert.match(read.text,/Wang, Ja/);
  assert.doesNotMatch(read.text,/First/);
});

test("a template must not silently reuse a previous person's answer in another record",async ()=>{
  const {result}=await fill({values:["company=private answer"]});
  const out=outDir("existing");
  const file={path:path.join(out,"data.csv"),kind:"csv"};
  fs.writeFileSync(file.path,"name\nAlex\n");
  const checked=await form({op:"fill",outDir:out,inputs:[{...result.files[0],kind:"pdf"},file],options:{batch:"zip"}});
  assert.deepEqual(checked.files,[]);
  assert.match(section(checked.report,"Records").rows[0][1].en,/company/);
  assert.doesNotMatch(JSON.stringify(checked.report),/private answer/);
});

test("batch radio groups use explicit export values, never a catch-all tick",async()=>{
  const out=outDir("radio");
  const pdf={...FORM,path:path.join(out,"choice.pdf")};
  await probe({op:"make_radio_group",path:pdf.path});
  const data={path:path.join(out,"data.csv"),kind:"csv",name:"data.csv"};
  for(const choice of ["yes","South","North"]){
    fs.writeFileSync(data.path,"Region\n"+choice+"\n");
    const result=await form({op:"fill",inputs:[pdf,data],outDir:outDir("radio-"+choice),options:{}});
    if(choice==="yes")assert(!result.files?.length);
    else assert.deepEqual((await probe({op:"radio_state",path:result.files[0].path})).selected,[choice]);
  }
});
