#!/bin/bash
# 在 Apple 芯片 Mac 上双击运行。所有步骤都在源码目录内执行。
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

# 在任务摘要中标出失败行，避免在注解里泄露构建机的本地路径。
show_build_error() {
    if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
        echo "::error file=build-mac.command,line=$1::Mac 打包或验证失败，退出码 $2"
    fi
    echo "打包未完成，请查看第 $1 行对应的步骤。" >&2
}
trap 'show_build_error "$LINENO" "$?"' ERR
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
    echo "请在 Apple 芯片 Mac 的原生终端里运行。" >&2
    exit 1
fi

if ! command -v npm >/dev/null || ! node -e 'process.exit(process.arch === "arm64" && Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    echo "请先安装 Apple 芯片版 Node.js 24 或更高版本及 npm。" >&2
    exit 1
fi

export CHROME_PATH="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
if [[ ! -x "$CHROME_PATH" ]]; then
    echo "制作应用图标需要 Google Chrome。请安装 Chrome 或设置 CHROME_PATH。" >&2
    exit 1
fi

echo "1/4  安装锁文件指定的 Mac 依赖"
npm ci --include=dev --no-audit --no-fund

echo "2/4  检查原生工程读写与版本配置"
node --experimental-strip-types --test tests/blend-native.test.cjs tests/release-version.test.cjs \
    tests/blender-project.test.ts tests/builtin-skill.test.ts

echo "3/4  准备桌面资源，运行发布检查并制作 DMG"
npm run desktop:pack:mac

echo "4/4  只读挂载并检查应用"
version="$(node -p 'require("./package.json").shortVersion')"
name="DirectorDesk-$version-arm64.dmg"
dmg="release/$name"
mount_dir="$(mktemp -d "${TMPDIR:-/tmp}/director-mac.XXXXXXXX")"
mounted=0

# 无论检查成功或失败，只卸载本次挂载的只读镜像。
detach_image() {
    if [[ "$mounted" == 1 ]]; then
        hdiutil detach "$mount_dir"
        mounted=0
    fi
    if [[ -d "$mount_dir" ]]; then
        rmdir "$mount_dir"
    fi
}

trap detach_image EXIT
hdiutil verify "$dmg"
hdiutil attach -readonly -nobrowse -mountpoint "$mount_dir" "$dmg"
mounted=1
app="$mount_dir/导演台.app"
plist="$app/Contents/Info.plist"
executable="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" = app.directordesk.desktop
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist")" = "$version"
test -s "$app/Contents/Resources/app.asar"
test -s "$app/Contents/Resources/LICENSE"
test -s "$app/Contents/Resources/skills/director-desk/SKILL.md"
binary="$app/Contents/MacOS/$executable"
test -x "$binary"
lipo "$binary" -verify_arch arm64
codesign --verify --deep --strict --verbose=2 "$app"

# 只在一次性构建机上自动启动安装包，避免影响本机已经打开的工程。
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
    node scripts/verify-mac-app.mjs "$binary"
fi
detach_image
trap - EXIT
(cd release && shasum -a 256 "$name" > "$name.sha256" && shasum -a 256 -c "$name.sha256")
echo "已生成 $PWD/$dmg"
if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
    open -R "$dmg"
fi
