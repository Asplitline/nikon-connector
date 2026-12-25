# 发布

版本号写在 `nsh.json` 的 `version`，每次交给商店的包把 `build` 加一。标签用 `v<version>`，带注释。

## 发布前

1. `nsh check`、`nsh test` 和两个扩展的 `cargo test` 都通过。
2. 真相机过一遍：Wi-Fi 连接、数据线连接、看图、存到手机、打标写回、遥控拍摄。
3. 把 `CHANGELOG.md` 里 `Unreleased` 的内容移到新版本下，写上日期。

## 需要的环境

- iOS：Xcode、Apple Distribution 证书、对应 `com.shouyong.nikonconnector` 的描述文件。
- Android：SDK（`platforms;android-35`、build-tools）、NDK（开发时用的是 27.3.13750724）、发布用的 keystore。
- 两端都要 Rust 和对应的 target，因为扩展会编进安装包：

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim aarch64-linux-android armv7-linux-androideabi
```

## 打包

```bash
# iOS：.nsh/out/Nikon Connector.ipa，用 Transporter 或 altool 传 TestFlight
nsh package --target ios \
  --sign "Apple Distribution: <团队名> (<团队 ID>)" \
  --profile AppStore.mobileprovision

# Android 商店包
NSH_KEYSTORE_PASSWORD=… nsh package --target android --format aab \
  --keystore release.jks --key-alias upload

# Android 直接安装的包
NSH_KEYSTORE_PASSWORD=… nsh package --target android --keystore release.jks --key-alias upload
```

证书、描述文件和 keystore 不进仓库。

## 权限说明

| 平台 | 权限 | 什么时候问 |
|---|---|---|
| iOS | 本地网络 | 第一次连 Wi-Fi 相机 |
| iOS | 添加到相册 | 第一次存照片 |
| iOS | 访问相机设备（数据线） | 第一次插上相机 |
| Android | USB 设备访问 | 每次插上新相机 |

Android 10 起写相册不需要权限；Android 8、9 需要存储权限，由扩展声明。
