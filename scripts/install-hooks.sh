#!/usr/bin/env bash
# 安裝 git pre-commit hook：每次 commit 前跑隱私檢查。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
hook=.git/hooks/pre-commit
cat > "$hook" <<'EOF'
#!/usr/bin/env bash
exec "$(git rev-parse --show-toplevel)/scripts/check-privacy.sh"
EOF
chmod +x "$hook" scripts/check-privacy.sh
echo "已安裝 $hook"
