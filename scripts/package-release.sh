#!/usr/bin/env bash
# 打一个平台的安装包，放进 .nsh/release。GitHub Actions 和本机用同一份。
# 用法：scripts/package-release.sh android|ios|macos
set -euo pipefail
cd "$(dirname "$0")/.."

target="${1:?用法：scripts/package-release.sh android|ios|macos}"
name="$(jq -er .name nsh.json)"
prefix="${name// /-}-v$(jq -er .version nsh.json)"
release=.nsh/release
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$release"

case "$target" in
  android)
    # 每一版都要用同一把密钥，不然用户没法覆盖升级。nsh 不给密钥时会悄悄用调试密钥，所以在这里拦住。
    : "${ANDROID_KEYSTORE:?要设成发布密钥（.jks）的路径}"
    : "${NSH_KEYSTORE_PASSWORD:?要设成发布密钥的密码}"
    nsh package --target android --out "$work" --keystore "$ANDROID_KEYSTORE" --key-alias release
    mv "$work/$name.apk" "$release/$prefix-android.apk"
    ;;
  ios)
    # 没有发布证书，包是未签名的：要用自己的 Apple ID 重签之后才能装。
    nsh package --target ios --out "$work"
    mkdir "$work/Payload"
    mv "$work/$name.app" "$work/Payload/"
    ditto -c -k --norsrc --keepParent "$work/Payload" "$release/$prefix-ios-unsigned.ipa"
    ;;
  macos)
    # 临时签名：没有 Developer ID 证书，用户第一次打开要在系统设置里放行。
    nsh package --target macos --arch universal --sign - --out "$work"
    mkdir "$work/dmg"
    mv "$work/$name.app" "$work/dmg/"
    ln -s /Applications "$work/dmg/Applications"
    hdiutil create -volname "$name" -srcfolder "$work/dmg" -format UDZO -ov "$release/$prefix-macos-universal.dmg"
    ;;
  *)
    echo "不认识的平台：$target" >&2
    exit 1
    ;;
esac
ls -l "$release"
