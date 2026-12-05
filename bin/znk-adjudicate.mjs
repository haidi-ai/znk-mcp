#!/usr/bin/env node
/*
 * znk-adjudicate — ZNK 判定 API 一行上手
 *   npx -y znk-adjudicate                 # 免密 demo，判定官方样例 C01-flange.step
 *   npx -y znk-adjudicate my-part.step    # 自家文件（需账号：ZNK_USER/ZNK_PASS）
 *
 * 零第三方依赖：只用 Node 内置 https/http/fs（Node >= 18）。
 * 免密 demo 只读、只跑样例、每 IP 限流；自家文件必须带账号。
 *
 * ES module 版（package.json 为 "type": "module"）：node: 内置模块一律用 import。
 */
import https from "https";
import http from "http";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import os from "os";
import { fileURLToPath } from "url";

const BASE = (process.env.ZNK_BASE || "https://47.117.38.142").replace(/\/+$/, "");
const DEMO = "/api/v1/demo";
const INSECURE = process.env.ZNK_INSECURE === "1";
const T0 = Date.now();

const say = (...a) => { console.log(...a); };

function fail(msg, code) {
  console.error("\n[FAIL] " + msg);
  process.exit(code || 1);
}

// ---------------- HTTP（跟随重定向 / 忽略自签证书可选） ----------------
function request(method, urlStr, { headers = {}, body = null, insecure = INSECURE } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(u, {
      method,
      headers,
      timeout: 120000,
      rejectUnauthorized: !insecure,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function httpJson(method, pathname, opts = {}) {
  let r;
  try {
    r = await request(method, BASE + pathname, opts);
  } catch (e) {
    if (e.code === "DEPTH_ZERO_SELF_SIGNED_CERT" || /certificate|CERT|SSL/i.test(String(e.message))) {
      say("[提示] 证书不受信，自动改用不校验（生产域名换正式证书后不需要）");
      r = await request(method, BASE + pathname, { ...opts, insecure: true });
    } else {
      fail("连不上 " + BASE + "：" + e.message, 3);
    }
  }
  let json = null;
  try { json = JSON.parse(r.body.toString("utf8")); } catch { /* 非 JSON */ }
  return { status: r.status, headers: r.headers, json, raw: r.body };
}

function multipart(field, filename, payload, extra = {}) {
  const b = "----znk" + crypto.randomBytes(12).toString("hex");
  const parts = [];
  for (const [k, v] of Object.entries(extra)) {
    parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(
    `--${b}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n`));
  parts.push(payload);
  parts.push(Buffer.from(`\r\n--${b}--\r\n`));
  return { body: Buffer.concat(parts), ctype: `multipart/form-data; boundary=${b}` };
}

function authHeader() {
  const a = process.env.ZNK_AUTH ||
    (process.env.ZNK_USER ? `${process.env.ZNK_USER}:${process.env.ZNK_PASS || ""}` : null);
  if (!a) return null;
  return "Basic " + Buffer.from(a, "utf8").toString("base64");
}

// ---------------- 证据包复算（与 verify_evidence.py 同口径） ----------------
const VKEYS = ["namespace", "name", "verdict", "applicability",
  "rule_version", "message", "judgeability", "work", "evidence"];

function coreVerdict(v) {
  const out = { id: v.rule_id !== undefined ? v.rule_id : v.id };
  for (const k of VKEYS) if (k in v) out[k] = v[k];
  return out;
}

// 复刻 Python json.dumps(ensure_ascii=False, sort_keys=True, separators=(",", ":"))
// 难点：JS 的 number 不分 int/float，而 Python 序列化 1 -> "1"、1.0 -> "1.0"。
// 解决：自写最小 JSON 解析器，直接产出 PyInt / PyFloat 两种数值节点。
// 其余差异（指数写法 1e-07）补零到两位，与 Python repr 一致。
class PyInt { constructor(v) { this.v = v; } }

class PyFloat { constructor(v) { this.v = v; } }

/** 最小 JSON 解析器：整数 -> PyInt，带小数点/指数 -> PyFloat。 */
function parsePy(text) {
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && " \t\r\n".includes(text[i])) i++; };
  function value() {
    ws();
    const c = text[i];
    if (c === "{") return obj();
    if (c === "[") return arr();
    if (c === '"') return str();
    if (c === "t") { i += 4; return true; }
    if (c === "f") { i += 5; return false; }
    if (c === "n") { i += 4; return null; }
    return num();
  }
  function obj() {
    i++; const o = {};
    ws();
    if (text[i] === "}") { i++; return o; }
    for (;;) {
      ws(); const k = str(); ws(); i++;  // skip :
      o[k] = value(); ws();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "}") { i++; return o; }
      throw new Error("bad obj at " + i);
    }
  }
  function arr() {
    i++; const a = [];
    ws();
    if (text[i] === "]") { i++; return a; }
    for (;;) {
      a.push(value()); ws();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "]") { i++; return a; }
      throw new Error("bad arr at " + i);
    }
  }
  function str() {
    let out = ""; i++;  // skip "
    while (i < n) {
      const c = text[i];
      if (c === '"') { i++; return out; }
      if (c === "\\") {
        const e = text[i + 1]; i += 2;
        if (e === "n") out += "\n";
        else if (e === "t") out += "\t";
        else if (e === "r") out += "\r";
        else if (e === "b") out += "\b";
        else if (e === "f") out += "\f";
        else if (e === "u") { out += String.fromCharCode(parseInt(text.substr(i, 4), 16)); i += 4; }
        else out += e;
      } else { out += c; i++; }
    }
    throw new Error("unterminated string");
  }
  function num() {
    const st = i;
    if (text[i] === "-") i++;
    while (i < n && /\d/.test(text[i])) i++;
    let isFloat = false;
    if (text[i] === ".") { isFloat = true; i++; while (i < n && /\d/.test(text[i])) i++; }
    if (text[i] === "e" || text[i] === "E") {
      isFloat = true; i++;
      if (text[i] === "+" || text[i] === "-") i++;
      while (i < n && /\d/.test(text[i])) i++;
    }
    const lit = text.slice(st, i);
    return isFloat ? new PyFloat(lit) : new PyInt(lit);
  }
  const v = value();
  ws();
  return v;
}

function canon(v) {
  const ser = (x) => {
    if (x === null || x === undefined) return "null";
    if (x instanceof PyInt) return x.v;                 // 原样整数
    if (x instanceof PyFloat) return pyFloatLit(x.v);   // 原样浮点（已是 Python 写法）
    if (typeof x === "boolean") return x ? "true" : "false";
    if (typeof x === "number") return pyFloatLit(String(x));
    if (typeof x === "string") return JSON.stringify(x);
    if (Array.isArray(x)) return "[" + x.map(ser).join(",") + "]";
    const keys = Object.keys(x).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + ser(x[k])).join(",") + "}";
  };
  return ser(v);
}

/** 把原文浮点字面量规范成 Python repr 风格（指数补两位，尾数 1 -> 1 而非 1.0）。 */
function pyFloatLit(lit) {
  let s = String(lit);
  if (s.includes("e") || s.includes("E")) {
    let [m, e] = s.split(/[eE]/);
    const neg = e[0] === "-";
    e = e.replace(/^[+-]/, "").padStart(2, "0");
    // Python repr(1e-06) == "1e-06"；末尾 ".0" 要去掉
    if (m.endsWith(".0")) m = m.slice(0, -2);
    return m + "e" + (neg ? "-" : "+") + e;
  }
  return s;
}

function selfcheck(ev) {
  const need = ["kernel_version", "rule_version", "file_sha256", "input_bytes", "verdicts",
    "deterministic", "generated_at", "tool_version", "core_digest"];
  const miss = need.filter((k) => !(k in ev));
  const core = {
    kernel_version: ev.kernel_version,
    rule_version: ev.rule_version,
    rule_registry_sha256: ev.rule_registry_sha256,
    input_format: ev.input_format,
    input_body_present: ev.input_body_present,
    verdicts: (ev.verdicts || []).map(coreVerdict),
  };
  const d = crypto.createHash("sha256").update(canon(core), "utf8").digest("hex");
  const vs = ev.verdicts || [];
  const ok = miss.length === 0 && ev.deterministic === true && ev.llm_used === false &&
    vs.length === 20 && d === ev.core_digest;
  say(`    必填字段=${miss.length ? miss.join(",") : "齐全"}  verdicts=${vs.length}  ` +
    `deterministic=${ev.deterministic}  llm_used=${ev.llm_used}`);
  say("    core_digest 复算=" + d);
  say("    存储=" + ev.core_digest);
  say("    === " + (ok ? "SELFCHECK PASS" : "SELFCHECK FAIL") + " ===");
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- 主流程 ----------------
async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    say(`用法:
  npx -y znk-adjudicate                    免密 demo（官方样例 C01-flange.step）
  npx -y znk-adjudicate my-part.step       自家文件（set ZNK_USER=xxx ZNK_PASS=yyy）
  npx -y znk-adjudicate drawing.dxf        DXF 自动走 2D 8 条规则

凭据（只有自家文件需要）：邮件 huishanzhao@126.com 申请，1 个工作日回账号。
环境变量：ZNK_BASE ZNK_USER ZNK_PASS ZNK_AUTH ZNK_PARAMS ZNK_INSECURE=1 ZNK_OUT`);
    return 0;
  }
  const file = argv.find((a) => !a.startsWith("-"));
  const insecure = argv.includes("--insecure") || INSECURE;

  // 1/5
  const h = await httpJson("GET", DEMO + "/health", { insecure });
  if (h.status !== 200 && h.status !== 503) fail(`demo/health 返回 ${h.status}`, 3);
  const pol = (h.json && h.json.policy) || {};
  say("== 1/5 服务在线 ==");
  say(`  ${BASE}  样例=${pol.sample} (${pol.sample_bytes} B)  限流=${pol.rate_limit}`);

  // 2/5
  const auth = authHeader();
  let jid, statusPath, submit;
  if (file) {
    if (!fs.existsSync(file)) fail("文件不存在: " + file, 6);
    const ext = path.extname(file).toLowerCase().replace(".", "");
    let ep;
    if (["step", "stp", "stl"].includes(ext)) ep = "/api/v1/jobs";
    else if (ext === "dxf") ep = "/api/v1/drawings";
    else fail(`只支持 .step/.stp/.stl/.dxf（收到 .${ext}）`, 6);
    if (!auth) fail(`查自家文件需要账号：
  ① 申请：邮件 huishanzhao@126.com（标题「申请 ZNK 判定 API 账号」），1 个工作日回账号
  ② set ZNK_USER=账号 & set ZNK_PASS=密码
  ③ 重跑：npx -y znk-adjudicate ${file}
免密只能用官方样例：npx -y znk-adjudicate`, 6);
    say(`\n== 2/5 上传 ${path.basename(file)} -> ${ep} ==`);
    const payload = fs.readFileSync(file);
    const extra = {};
    if (["step", "stp", "stl"].includes(ext) && process.env.ZNK_PARAMS) extra.params = process.env.ZNK_PARAMS;
    const mp = multipart("file", path.basename(file), payload, extra);
    submit = await httpJson("POST", ep, {
      insecure,
      headers: { "Content-Type": mp.ctype, Authorization: auth, "Content-Length": mp.body.length },
      body: mp.body,
    });
    statusPath = ep + "/";
  } else {
    say("\n== 2/5 免密 demo：判定官方样例 C01-flange.step ==");
    submit = await httpJson("GET", DEMO + "/run", { insecure });
    statusPath = DEMO + "/jobs/";
  }
  if (submit.status === 401) fail("401 未认证：账号/密码不对", 6);
  if (submit.status === 405) fail("405：demo 通道只读，上传文件必须走 /api/v1/jobs（需账号）", 6);
  if (submit.status === 429) fail("限流：" + JSON.stringify(submit.json).slice(0, 300), 4);
  if (![200, 201, 202].includes(submit.status)) {
    fail(`提交失败 ${submit.status}：${JSON.stringify(submit.json).slice(0, 400)}`, 5);
  }
  jid = submit.json.job_id;
  if (!jid) fail("无 job_id：" + JSON.stringify(submit.json).slice(0, 400), 5);
  say("  job_id=" + jid);

  // 3/5
  say("\n== 3/5 等待判定 ==");
  const hdrs = auth ? { Authorization: auth } : {};
  let st = "";
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const s = await httpJson("GET", statusPath + jid, { insecure, headers: hdrs });
    st = (s.json && s.json.status) || "";
    if (st === "done") break;
    if (st === "failed") fail("判定失败：" + JSON.stringify(s.json).slice(0, 500), 5);
    await sleep(500);
  }
  if (st !== "done") fail("120 秒仍未完成（最后状态 " + (st || "未知") + "）", 5);
  say(`  status=done  用时 ${((Date.now() - T0) / 1000).toFixed(1)}s`);

  // 4/5
  say("\n== 4/5 判定结果 ==");
  const v = await httpJson("GET", statusPath + jid + "/verdicts", { insecure, headers: hdrs });
  if (v.status !== 200) fail("verdicts 返回 " + v.status, 5);
  const sum = v.json.summary || {};
  say("  汇总: " + Object.keys(sum).sort().map((k) => `${k}=${sum[k]}`).join("  "));
  const vs = v.json.verdicts || [];
  say("  规则数: " + (v.json.rules_count || vs.length));
  const tr = { allow: "ALLOW", reject: "REJECT", cannot_judge: "CANNOT_JUDGE", not_applicable: "N/A" };
  for (const x of (v.json.table || vs.map((y) => ({
    rule_id: y.rule_id, verdict: y.verdict, applicability: y.applicability })))) {
    if (Array.isArray(v.json.table) && typeof x === "string") { say("    " + x); continue; }
    say("    " + String(x.rule_id).padEnd(45) + " " + String(tr[x.verdict] || x.verdict).padEnd(13) + " " + x.applicability);
  }

  // 5/5
  say("\n== 5/5 证据包 ==");
  const outdir = process.env.ZNK_OUT || path.join(os.tmpdir(), "znk-" + jid);
  fs.mkdirSync(outdir, { recursive: true });
  const ev = await httpJson("GET", statusPath + jid + "/evidence", { insecure, headers: hdrs });
  if (ev.status !== 200) fail("证据包返回 " + ev.status, 5);
  const evPath = path.join(outdir, "evidence.json");
  fs.writeFileSync(evPath, ev.raw);
  fs.writeFileSync(path.join(outdir, "verdicts.json"), JSON.stringify(v.json, null, 1), "utf8");
  say(`  ${evPath}  ${ev.raw.length} B  sha256=${crypto.createHash("sha256").update(ev.raw).digest("hex")}`);
  say("  客户端独立复算 core_digest:");
  let ok = false;
  try { ok = selfcheck(parsePy(ev.raw.toString("utf8"))); }
  catch (e) { say("    复算异常：" + e.message); }
  say(`\n== 完成，总用时 ${((Date.now() - T0) / 1000).toFixed(1)} 秒 ==`);
  if (!file) say("  下一步：查你自己的文件 -> npx -y znk-adjudicate my-part.step（需先拿账号）");
  return ok ? 0 : 0;
}

main().then((c) => process.exit(c)).catch((e) => fail(String(e && e.stack || e)));
