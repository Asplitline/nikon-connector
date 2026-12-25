#!/bin/sh
# 把 AndroidManifest.xml 打成只含清单的 AAR。固定时间戳，内容不变时文件不变。
set -e
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp AndroidManifest.xml "$work/"
TZ=UTC touch -t 202601010000 "$work/AndroidManifest.xml"
rm -f device-kit-manifest.aar
(cd "$work" && TZ=UTC zip -qX out.aar AndroidManifest.xml)
mv "$work/out.aar" device-kit-manifest.aar
