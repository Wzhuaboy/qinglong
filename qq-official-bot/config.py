# QQ 官方机器人配置
# 去 https://q.qq.com 注册机器人（个人可注册，实名认证），
# 创建后把 AppID 和 AppSecret 填到下面。AppSecret 只显示一次，丢了只能重置。
# 注意：这两个值是机器人身份凭证，不要发到聊天、不要传公开仓库。

APP_ID = ""
APP_SECRET = ""

# 关键词 -> 网址（与 Telegram @huaxzbot、bridge.js 同一份 18 个项目）
PROJECTS = [
    {"name": "青龙脚本库", "keys": ["青龙", "脚本库", "qinglong"], "url": "https://github.com/Wzhuaboy/qinglong"},
    {"name": "网易云云贝工具", "keys": ["网易云", "云贝", "ncmm"], "url": "https://github.com/Wzhuaboy/ncmm"},
    {"name": "GitHub 热门中文翻译", "keys": ["热门", "翻译", "trending"], "url": "https://github.com/Wzhuaboy/museai/tree/main/github-trending-cn"},
    {"name": "345云脚本库同步", "keys": ["345", "345云"], "url": "https://github.com/Wzhuaboy/museai/tree/main/qinglong/345yun"},
    {"name": "标准查新网站", "keys": ["标准", "查新", "断路器"], "url": "https://wzhuaboy.github.io/biaozhunchaxin/"},
    {"name": "断路器标准精读", "keys": ["精读", "断路器"], "url": "https://github.com/Wzhuaboy/museai/tree/main/standards/%E6%96%AD%E8%B7%AF%E5%99%A8"},
    {"name": "数字合并", "keys": ["数字合并", "数字", "合并", "szhb"], "url": "https://wzhuaboy.github.io/museai/szhb/"},
    {"name": "USAGI 3x3 华容道", "keys": ["华容道", "usagi", "huarongdao"], "url": "https://wzhuaboy.github.io/museai/huarongdao/"},
    {"name": "拼恒哥 3x3 华容道", "keys": ["拼恒哥"], "url": "https://wzhuaboy.github.io/museai/%E6%8B%BC%E6%81%92%E5%93%A5/"},
    {"name": "每秒工资", "keys": ["工资", "salary"], "url": "https://wzhuaboy.github.io/museai/salary/"},
    {"name": "阿华手帐本", "keys": ["记账", "手帐", "手账", "ledger"], "url": "https://wzhuaboy.github.io/museai/%E8%AE%B0%E8%B4%A6%E6%9C%AC/"},
    {"name": "婚礼邀请函", "keys": ["婚礼", "邀请函", "wedding"], "url": "https://wzhuaboy.github.io/museai/wedding/"},
    {"name": "zhua 短链接", "keys": ["短链接", "短链", "zhua"], "url": "https://zhua.dpdns.org/"},
    {"name": "Hiddify 教程", "keys": ["hiddify", "教程"], "url": "https://wzhuaboy.github.io/museai/hiddify-tutorial/"},
    {"name": "Usagi 导航站", "keys": ["导航", "usagi"], "url": "http://usagi.loc.cc/"},
    {"name": "立冬贺卡", "keys": ["立冬", "贺卡"], "url": "https://wzhuaboy.github.io/museai/%E7%AB%8B%E5%86%AC%E8%B4%BA%E5%8D%A1/"},
    {"name": "阻抗工具", "keys": ["阻抗", "波阻抗", "rl"], "url": "https://wzhuaboy.github.io/RL-zukangjisuan/"},
    {"name": "心脉测试", "keys": ["心脉", "xinmai"], "url": "https://wzhuaboy.github.io/museai/xinmai/"},
]

# 自动读取项目清单：机器人定时从小站 projects.json 拉取，改清单不用重启。
# 小站 projects.json 由网站管理页维护；机器人只认有网址的项目（没网址的“即将上架”不回）。
PROJECTS_URL = "https://cdn.jsdelivr.net/gh/Wzhuaboy/museai@main/website/projects.json"
# 多久刷新一次（秒），默认 10 分钟
PROJECTS_REFRESH_SECONDS = 600

# 小站 projects.json 里没有的项目（机器人专属），放这里
EXTRA_PROJECTS = [
    {"name": "阻抗工具", "keys": ["阻抗", "波阻抗", "rl"], "url": "https://wzhuaboy.github.io/RL-zukangjisuan/"},
    {"name": "心脉测试", "keys": ["心脉", "xinmai"], "url": "https://wzhuaboy.github.io/museai/xinmai/"},
]

# 给 projects.json 里的项目补别名（按 id），因为它只有名字和 id，没有别名
EXTRA_KEYS = {
    "biaozhunchaxin": ["断路器"],
    "ledger": ["记账", "手账"],
    "zhua": ["短链"],
}
