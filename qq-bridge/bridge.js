// qq-bridge: NapCat (OneBot v11) keyword -> URL auto-reply.
// Same 18 projects as huaxzbot (Telegram). Triggers on private messages
// and on any group message in a group the bot QQ is in.
// Group messages with no keyword match stay silent, otherwise every
// casual message would get a "not found" reply.
// Zero dependencies: uses the Node 22+ built-in WebSocket client.
// Run: NAPCAT_WS=ws://127.0.0.1:3001 node bridge.js

const WS_URL = process.env.NAPCAT_WS || "ws://127.0.0.1:3001";

const PROJECTS = [
  { name: "青龙脚本库", keys: ["青龙", "脚本库", "qinglong"], url: "https://github.com/Wzhuaboy/qinglong" },
  { name: "网易云云贝工具", keys: ["网易云", "云贝", "ncmm"], url: "https://github.com/Wzhuaboy/ncmm" },
  { name: "GitHub 热门中文翻译", keys: ["热门", "翻译", "trending"], url: "https://github.com/Wzhuaboy/museai/tree/main/github-trending-cn" },
  { name: "345云脚本库同步", keys: ["345", "345云"], url: "https://github.com/Wzhuaboy/museai/tree/main/qinglong/345yun" },
  { name: "标准查新网站", keys: ["标准", "查新", "断路器"], url: "https://wzhuaboy.github.io/biaozhunchaxin/" },
  { name: "断路器标准精读", keys: ["精读", "断路器"], url: "https://github.com/Wzhuaboy/museai/tree/main/standards/%E6%96%AD%E8%B7%AF%E5%99%A8" },
  { name: "数字合并", keys: ["数字合并", "数字", "合并", "szhb"], url: "https://wzhuaboy.github.io/museai/szhb/" },
  { name: "USAGI 3x3 华容道", keys: ["华容道", "usagi", "huarongdao"], url: "https://wzhuaboy.github.io/museai/huarongdao/" },
  { name: "拼恒哥 3x3 华容道", keys: ["拼恒哥"], url: "https://wzhuaboy.github.io/museai/%E6%8B%BC%E6%81%92%E5%93%A5/" },
  { name: "每秒工资", keys: ["工资", "salary"], url: "https://wzhuaboy.github.io/museai/salary/" },
  { name: "阿华手帐本", keys: ["记账", "手帐", "手账", "ledger"], url: "https://wzhuaboy.github.io/museai/%E8%AE%B0%E8%B4%A6%E6%9C%AC/" },
  { name: "婚礼邀请函", keys: ["婚礼", "邀请函", "wedding"], url: "https://wzhuaboy.github.io/museai/wedding/" },
  { name: "zhua 短链接", keys: ["短链接", "短链", "zhua"], url: "https://zhua.dpdns.org/" },
  { name: "Hiddify 教程", keys: ["hiddify", "教程"], url: "https://wzhuaboy.github.io/museai/hiddify-tutorial/" },
  { name: "Usagi 导航站", keys: ["导航", "usagi"], url: "http://usagi.loc.cc/" },
  { name: "立冬贺卡", keys: ["立冬", "贺卡"], url: "https://wzhuaboy.github.io/museai/%E7%AB%8B%E5%86%AC%E8%B4%BA%E5%8D%A1/" },
  { name: "阻抗工具", keys: ["阻抗", "波阻抗", "rl"], url: "https://wzhuaboy.github.io/RL-zukangjisuan/" },
  { name: "心脉测试", keys: ["心脉", "xinmai"], url: "https://wzhuaboy.github.io/museai/xinmai/" },
];

function listAll() {
  return PROJECTS.map((p, i) => (i + 1) + ". " + p.name).join("\n");
}

function helpText() {
  return "发关键词查网页地址，比如：数字合并\n\n全部项目：\n" + listAll();
}

function findHits(q) {
  return PROJECTS.filter((p) => {
    if (p.name.toLowerCase().includes(q)) return true;
    return p.keys.some((k) => k.toLowerCase().includes(q) || q.includes(k.toLowerCase()));
  });
}

function buildReply(text, isGroup) {
  const q = text.trim().toLowerCase();
  if (!q) return null;
  if (q === "/start" || q === "帮助" || q === "help") return helpText();
  const hits = findHits(q);
  if (hits.length === 1) return hits[0].name + "\n" + hits[0].url;
  if (hits.length > 1) {
    return "找到 " + hits.length + " 个：\n" + hits.map((p) => p.name + "\n" + p.url).join("\n\n");
  }
  if (isGroup) return null; // 群里没命中就不回，避免刷屏
  return "没找到 [" + text.trim() + "]，试试这些关键词：\n" + listAll();
}

function extractText(msg) {
  if (typeof msg.message === "string") return msg.message;
  if (Array.isArray(msg.message)) {
    return msg.message
      .filter((s) => s && s.type === "text")
      .map((s) => s.data.text)
      .join("");
  }
  return "";
}

function send(ws, messageType, id, text, replyId) {
  const message = [];
  if (replyId) message.push({ type: "reply", data: { id: String(replyId) } });
  message.push({ type: "text", data: { text } });
  const params = { message_type: messageType, message, auto_escape: false };
  if (messageType === "private") params.user_id = id;
  else params.group_id = id;
  ws.send(JSON.stringify({ action: "send_msg", params }));
}

let ws = null;
let retryMs = 3000;

function connect() {
  console.log(new Date().toISOString(), "[bridge] connecting", WS_URL);
  ws = new WebSocket(WS_URL);
  ws.onopen = () => {
    retryMs = 3000;
    console.log(new Date().toISOString(), "[bridge] connected");
  };
  ws.onmessage = (ev) => {
    let data;
    try {
      data = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!data || data.post_type !== "message") return;
    if (data.user_id && data.self_id && data.user_id === data.self_id) return;
    const text = extractText(data);
    if (!text.trim()) return;
    const isGroup = data.message_type === "group";
    const id = isGroup ? data.group_id : data.user_id;
    console.log(
      new Date().toISOString(),
      "[recv]",
      isGroup ? "group:" + id : "private:" + id,
      "from",
      data.user_id,
      JSON.stringify(text)
    );
    const reply = buildReply(text, isGroup);
    if (!reply) return;
    send(ws, data.message_type, id, reply, isGroup ? data.message_id : null);
    console.log(
      new Date().toISOString(),
      "[reply]",
      isGroup ? "group:" + id : "private:" + id,
      JSON.stringify(reply.slice(0, 80))
    );
  };
  ws.onclose = () => {
    console.log(new Date().toISOString(), "[bridge] closed, retry in", retryMs, "ms");
    setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 30000);
  };
  ws.onerror = (e) => {
    console.log(new Date().toISOString(), "[bridge] error", (e && e.message) || e);
  };
}

connect();
