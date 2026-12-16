#!/bin/sh
# Double-click on macOS: installs the AmphionLive plugin into DSH. Uses DSH's own Node when none is on PATH.
cd "$(dirname "$0")" || exit 1
NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  for candidate in "$HOME"/.dsh/dsh-runtimes/*/dependencies/node/bin/node; do
    [ -x "$candidate" ] && NODE="$candidate" && break
  done
fi
if [ -z "$NODE" ]; then
  echo "没有找到 Node。请先安装并打开一次 DSH 桌面版，再双击本文件。"
else
  "$NODE" install.mjs "$@"
fi
echo "按回车键关闭窗口"
read -r _
