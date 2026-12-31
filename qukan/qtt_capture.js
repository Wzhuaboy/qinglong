// 趣头条抓包（Quantumult X）：打开趣头条App登录后进签到/任务页触发
// 抓到后通知里给出整行 export，复制到青龙「配置文件」config.sh 即可
const url = $request.url;
const headers = $request.headers || {};
function q(name){ const m = url.match(new RegExp('[?&]'+name+'=([^&]+)')); return m ? decodeURIComponent(m[1]) : ''; }
const token = q('token');
if (token) {
  const tk = headers['x-tk'] || headers['X-Tk'] || q('tk');
  const line = "export QK_ACCOUNT='" + [token, tk, q('tuid'), q('uuid'), q('distinct_id'), q('oaid')].join('|') + "'";
  if ($prefs.valueForKey('qk_account') !== line) {
    $prefs.setValueForKey(line, 'qk_account');
    console.log(line);
    $notify('趣头条抓包成功', '复制下面整行到青龙配置文件 config.sh', line);
  }
}
$done({});
