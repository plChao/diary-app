#!/usr/bin/env bash
# 隱私檢查：確認要 commit / 部署的檔案裡沒有私人資料。
#
#   scripts/check-privacy.sh            檢查 git index（pre-commit、CI 用）
#   scripts/check-privacy.sh --history  另外檢查整個 git 歷史（第一次 push 前用）
#
# 有 private/ 的時候，會把 private/*.md、*.txt 裡的每個 ID / token 拿來比對；
# CI 上沒有 private/，只跑 pattern 檢查。找到東西就 exit 1，而且不會把找到的值印出來。
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

HISTORY=0
[ "${1:-}" = "--history" ] && HISTORY=1
fail=0
bad() { echo "✗ $*"; fail=1; }

# 允許出現的 email（git 的 noreply、AI 共同作者標記）
EMAIL_ALLOW='(users\.noreply\.github\.com|noreply@anthropic\.com|noreply@github\.com)'
PATTERNS=(
  'docs\.google\.com/spreadsheets/d/[A-Za-z0-9_-]{20,}'
  'drive\.google\.com/drive/folders/[A-Za-z0-9_-]{20,}'
  'drive\.google\.com/file/d/[A-Za-z0-9_-]{20,}'
  'script\.google\.com/macros/s/[A-Za-z0-9_-]{20,}'
  '"scriptId"[[:space:]]*:[[:space:]]*"[A-Za-z0-9_-]{20,}'
  '[0-9]{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com'
)
EMAIL_RE='[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'
TOKEN_RE='[A-Za-z0-9+/_-]{40,}={0,2}'

# ---- 1. 不該被追蹤的檔案 ----
tracked=$(git ls-files --cached)
echo "$tracked" | grep -E '^(private/|\.clasp\.json$|\.clasprc\.json$|.*\.local\.|\.env)' >/dev/null && bad "有不該 commit 的檔案：$(echo "$tracked" | grep -E '^(private/|\.clasp\.json$|\.clasprc\.json$|.*\.local\.|\.env)' | tr '\n' ' ')"
echo "$tracked" | grep -E '\.zip$' >/dev/null && bad "有 .zip 檔被追蹤（zip 裡可能有 private/）"

# ---- 2. 私人 ID 清單 ----
secrets=()
if [ -d private ]; then
  while IFS= read -r s; do [ -n "$s" ] && secrets+=("$s"); done < <(
    cat private/*.md private/*.txt 2>/dev/null | grep -oE '[A-Za-z0-9+/_=-]{25,}' | sort -u
  )
  # 也比對 git 以外的 email（例如 private 裡寫的）
  while IFS= read -r s; do [ -n "$s" ] && secrets+=("$s"); done < <(
    cat private/*.md private/*.txt 2>/dev/null | grep -oE "$EMAIL_RE" | grep -vE "$EMAIL_ALLOW" | sort -u
  )
  echo "· 從 private/ 讀到 ${#secrets[@]} 個要比對的值"
else
  echo "· 沒有 private/（CI），只跑 pattern 檢查"
fi

check_text() { # $1 = 說明, stdin = 內容
  local label=$1 content
  content=$(cat)
  for s in "${secrets[@]+"${secrets[@]}"}"; do
    printf '%s' "$content" | grep -qF -- "$s" && bad "${label}：出現 private/ 裡的值（長度 ${#s}）"
  done
  for p in "${PATTERNS[@]}"; do
    printf '%s' "$content" | grep -qE -- "$p" && bad "${label}：符合 pattern $p"
  done
  local emails
  emails=$(printf '%s' "$content" | grep -oE "$EMAIL_RE" | grep -vE "$EMAIL_ALLOW" | sort -u)
  [ -n "$emails" ] && bad "${label}：有 email 地址（$(echo "$emails" | wc -l | tr -d ' ') 個）"
  local toks
  toks=$(printf '%s' "$content" | grep -oE -- "$TOKEN_RE" | sort -u)
  [ -n "$toks" ] && bad "${label}：有看起來像 token 的長字串（$(echo "$toks" | wc -l | tr -d ' ') 個）"
}

# ---- 3. index 裡的每個文字檔 ----
while IFS= read -r f; do
  [ -f "$f" ] || continue
  git show ":$f" 2>/dev/null | grep -Iq . 2>/dev/null || continue   # 跳過二進位檔
  check_text "$f" < <(git show ":$f")
done <<< "$tracked"

# ---- 4. 整個歷史 ----
if [ "$HISTORY" = 1 ] && git rev-parse --verify -q HEAD >/dev/null; then
  check_text "git 歷史（diff 與 commit 訊息）" < <(git log -p --all --format='%s%n%b')
  ids=$(git log --all --format='%ae%n%ce' | sort -u | grep -vE "$EMAIL_ALLOW")
  [ -n "$ids" ] && bad "git 歷史的作者 / committer email 不是 noreply（請用 GitHub 的 noreply email）"
  if command -v gitleaks >/dev/null; then
    { gitleaks git --no-banner --redact -l warn . 2>/dev/null || gitleaks detect --no-banner --redact -q; } || bad "gitleaks 有發現"
  else
    echo "· 沒有安裝 gitleaks，略過"
  fi
fi

if [ "$fail" = 0 ]; then echo "✓ 隱私檢查通過"; else echo "隱私檢查沒有通過"; fi
exit "$fail"
