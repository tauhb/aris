#!/usr/bin/env bash
# Liệt kê giấy phép của gói bên thứ ba trong các image phát hành (spec N1 mục 8). In Markdown ra stdout.
# Dùng: licenses.sh <image aris-app> <image aris-computer>. Cần đã `pnpm install`.
set -euo pipefail
cd "$(dirname "$0")/../.."
echo "# Gói bên thứ ba trong Aris"
echo
echo "## Gói npm (aris-app, aris-web)"
echo
echo "Toàn văn giấy phép của gói trong aris-app nằm ở \`node_modules/<gói>/LICENSE\` bên trong image."
echo
pnpm licenses list --prod --json | node -e '
const groups = JSON.parse(require("fs").readFileSync(0, "utf8"))
for (const license of Object.keys(groups).sort()) {
  console.log(`### ${license}\n`)
  for (const p of groups[license].sort((a, b) => a.name.localeCompare(b.name))) console.log(`- ${p.name} ${p.versions.join(", ")}${p.homepage ? ` (${p.homepage})` : ""}`)
  console.log("")
}'
echo "## Chương trình chép thẳng vào image"
echo
echo "- rclone (MIT), Docker CLI (Apache-2.0) trong aris-app; Caddy (Apache-2.0) trong aris-web"
echo "- github.com/coder/websocket (ISC), github.com/creack/pty (MIT) trong aris-hand"
for image in "$1" "$2"; do
  echo
  echo "## Gói Debian trong ${image##*/}"
  echo
  echo "Giấy phép của từng gói nằm ở \`/usr/share/doc/<gói>/copyright\` bên trong image."
  echo
  # shellcheck disable=SC2016  # ${...} là cú pháp của dpkg-query
  docker run --rm --network none --entrypoint dpkg-query "$image" -W -f '- ${Package} ${Version}\n'
done
