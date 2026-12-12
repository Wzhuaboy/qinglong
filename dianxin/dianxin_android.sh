#!/data/data/com.termux/files/usr/bin/bash
set -e
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  pkg update -y && pkg install -y python
fi
python3 -c "import requests, Crypto, certifi" 2>/dev/null || pip install requests pycryptodome certifi
if [ ! -f dianxin.py ]; then
  curl -L -o dianxin.py "https://raw.githubusercontent.com/Wzhuaboy/qinglong/main/dianxin/%E7%94%B5%E4%BF%A1%E4%BB%BB%E5%8A%A1%E5%8A%A0%E8%BD%AC%E7%9B%98.py"
fi
if [ ! -f account.txt ]; then
  echo "首次运行，请输入电信账号，格式 手机号#服务密码#AndroidID"
  echo "多账号用 & 分隔，AndroidID 可不填（手机号#服务密码）"
  read -r ACC
  printf '%s' "$ACC" > account.txt
  chmod 600 account.txt
fi
export chinaTelecomAccount="$(cat account.txt)"
python3 dianxin.py
