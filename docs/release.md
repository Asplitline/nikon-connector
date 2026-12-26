# 发布

推送 `v<version>` 标签，GitHub Actions（`.github/workflows/release.yml`）就会跑检查、打包，发到 GitHub Release：

| 文件 | 签名 |
|---|---|
| `Nikon-Connector-v<version>-android.apk` | 发布密钥，能覆盖升级 |
| `Nikon-Connector-v<version>-macos-universal.dmg` | 临时签名，没有公证：用户第一次打开要在系统设置里放行 |
| `Nikon-Connector-v<version>-ios-unsigned.ipa` | 未签名，要用自己的 Apple ID 重签后才能装 |
| `SHA256SUMS.txt` | — |

## 发一版

1. 真相机过一遍：Wi-Fi 连接、数据线连接、看图、存到手机、打标写回、遥控拍摄。
2. 改 `nsh.json`：`version` 改成新版本，`build` 加一。
3. 把 `CHANGELOG.md` 里 `Unreleased` 的内容移到 `## [<version>] - <日期>` 下，它会成为 Release 的说明。
4. 合进 `main` 后打带注释的标签并推送：

```bash
git tag -a v0.2.0 -m "v0.2.0"
git push origin v0.2.0
```

标签和 `nsh.json` 的版本对不上，或者更新日志里没有这一版，流程会停下，不会发布。
只想试打包，就在 Actions 页手动运行「发布」；PR 改到打包用的文件时也会自动试打。包留在那次运行的 Artifacts 里，不会发布。

## Android 发布密钥

每一版必须用同一把密钥，换了之后用户只能卸载重装，应用里的标记会丢。流程从仓库的两个 Secret 里取：

| Secret | 内容 |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `release.jks` 的 base64，别名是 `release` |
| `ANDROID_KEYSTORE_PASSWORD` | 密钥的密码 |

证书指纹（SHA-256）：`0A:A0:ED:31:BB:E4:CA:C7:43:DD:0D:69:E8:90:18:39:7D:6A:D9:8B:9A:3B:04:34:72:87:2A:01:27:D6:0A:24`。
Secret 存进去就读不出来，密钥文件和密码要另外备份。证书、描述文件和 keystore 不进仓库。

## 在本机打包

流程用的是同一个脚本，包放在 `.nsh/release`：

```bash
ANDROID_KEYSTORE=release.jks NSH_KEYSTORE_PASSWORD=… scripts/package-release.sh android
scripts/package-release.sh ios
scripts/package-release.sh macos
```

- iOS、macOS：需要 Xcode。
- Android：SDK（`platforms;android-36`、build-tools）和 NDK（开发时用的是 27.3.13750724）。
- 都要 Rust 和对应的 target，因为扩展会编进安装包：

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim aarch64-linux-android armv7-linux-androideabi x86_64-apple-darwin
```

## 应用商店的包

商店的包没有自动化，要在本机打：

```bash
# iOS：.nsh/out/Nikon Connector.ipa，用 Transporter 或 altool 传 TestFlight
nsh package --target ios \
  --sign "Apple Distribution: <团队名> (<团队 ID>)" \
  --profile AppStore.mobileprovision

# Google Play
NSH_KEYSTORE_PASSWORD=… nsh package --target android --format aab \
  --keystore release.jks --key-alias release
```

## 权限说明

| 平台 | 权限 | 什么时候问 |
|---|---|---|
| iOS | 本地网络 | 第一次连 Wi-Fi 相机 |
| iOS、macOS | 添加到相册 | 第一次存照片 |
| iOS | 访问相机设备（数据线） | 第一次插上相机 |
| Android | USB 设备访问 | 每次插上新相机 |

Android 10 起写相册不需要权限；Android 8、9 需要存储权限，由扩展声明。
