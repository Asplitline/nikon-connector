use std::{
    fs::File,
    io,
    os::fd::FromRawFd,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use nsh::{
    jni::{
        JNIEnv,
        errors::{Error, Result as JniResult},
        objects::{GlobalRef, JObject, JString},
    },
    permissions::{self, Permission},
};
use nsh_core::prelude::*;

use super::{Kind, denied, failed, file_error, media_type};
use crate::{
    PhotoAccess, SaveOptions,
    android::{context, sdk},
};

const WRITE_STORAGE: &str = "android.permission.WRITE_EXTERNAL_STORAGE";

/// Android 10 起往 MediaStore 加自己的文件不需要权限。
fn needs_permission() -> bool {
    nsh::with_env(sdk).is_ok_and(|level| level < 29)
}

pub(crate) fn access() -> PhotoAccess {
    if !needs_permission() {
        return PhotoAccess::Granted;
    }
    match permissions::state(WRITE_STORAGE) {
        Ok(Permission::Granted) => PhotoAccess::Granted,
        Ok(Permission::Default) => PhotoAccess::Undetermined,
        _ => PhotoAccess::Denied,
    }
}

pub(crate) async fn save(path: String, options: SaveOptions) -> Result<String, JsError> {
    let legacy = needs_permission();
    if legacy {
        let answers = permissions::request(&[WRITE_STORAGE])
            .await
            .map_err(|error| failed(format_args!("没能申请存储权限：{error}")))?;
        if answers.first() != Some(&Permission::Granted) {
            return Err(denied());
        }
    }
    blocking(move || {
        let (kind, mime) = media_type(&options.file_name)?;
        let photo = Photo {
            source: File::open(path).map_err(file_error)?,
            kind,
            mime,
            captured_at: options.captured_at.as_deref().and_then(epoch_millis),
            options: &options,
        };
        if legacy {
            photo.save_to_shared_dir()
        } else {
            photo.save_to_media_store()
        }
    })
    .await
    .map_err(failed)?
}

struct Photo<'a> {
    source: File,
    kind: Kind,
    mime: &'static str,
    captured_at: Option<i64>,
    options: &'a SaveOptions,
}

impl Photo<'_> {
    fn top_dir(&self) -> &'static str {
        match self.kind {
            Kind::Image => "Pictures",
            Kind::Video => "Movies",
        }
    }

    /// Android 10 起。
    fn save_to_media_store(mut self) -> Result<String, JsError> {
        let (uri, text) = nsh::with_env(|env| {
            let values = self.values(env)?;
            put_string(
                env,
                &values,
                "relative_path",
                &format!("{}/{}", self.top_dir(), self.options.album),
            )?;
            put_int(env, &values, "is_pending", 1)?;
            let collection = self.collection(env, "external_primary")?;
            insert(env, &collection, &values)
        })
        .map_err(failed)?;
        let written = open_for_write(&uri)
            .map_err(failed)
            .and_then(|file| self.copy_to(file))
            .and_then(|()| {
                self.set_modified(data_path(&uri).map_err(io::Error::other));
                publish(&uri).map_err(failed)
            });
        if let Err(error) = written {
            if let Err(left) = delete(&uri) {
                log::warn!("没存完的相册条目删不掉：{text}：{left}");
            }
            return Err(error);
        }
        Ok(text)
    }

    /// Android 9 及以前没有 `RELATIVE_PATH`，自己写到公共目录再登记。
    fn save_to_shared_dir(mut self) -> Result<String, JsError> {
        let dir = nsh::with_env(|env| public_dir(env, self.top_dir()))
            .map_err(failed)?
            .join(&self.options.album);
        std::fs::create_dir_all(&dir).map_err(file_error)?;
        let (path, file) = create_unique(&dir, &self.options.file_name).map_err(file_error)?;
        let saved = self.copy_to(file).and_then(|()| {
            self.set_modified(Ok(&path));
            nsh::with_env(|env| {
                let values = self.values(env)?;
                put_string(env, &values, "_data", &path.to_string_lossy())?;
                let collection = self.collection(env, "external")?;
                insert(env, &collection, &values)
            })
            .map_err(failed)
        });
        match saved {
            Ok((_, text)) => Ok(text),
            Err(error) => {
                let _ = std::fs::remove_file(&path);
                Err(error)
            }
        }
    }

    fn copy_to(&mut self, mut file: File) -> Result<(), JsError> {
        io::copy(&mut self.source, &mut file).map_err(file_error)?;
        Ok(())
    }

    /// 登记后系统会重新扫描，`DATE_TAKEN` 只认 EXIF；EXIF 没写时区的，
    /// 系统拿修改时间推算，相差超过一天就当没有拍摄时间。
    ///
    /// 要按路径设：MediaStore 给的描述符不归我们所有，改时间会报 EPERM。
    /// 有的系统按路径也不让改；照片已经拷好了，设不上只影响排序，不算保存失败。
    fn set_modified(&self, path: io::Result<impl AsRef<Path>>) {
        let Some(millis) = self
            .captured_at
            .and_then(|millis| u64::try_from(millis).ok())
        else {
            return;
        };
        let time = SystemTime::UNIX_EPOCH + Duration::from_millis(millis);
        if let Err(error) = path
            .and_then(File::open)
            .and_then(|file| file.set_modified(time))
        {
            log::warn!("照片的修改时间没有设上：{error}");
        }
    }

    fn values<'local>(&self, env: &mut JNIEnv<'local>) -> JniResult<JObject<'local>> {
        let values = env.new_object("android/content/ContentValues", "()V", &[])?;
        put_string(env, &values, "_display_name", &self.options.file_name)?;
        put_string(env, &values, "mime_type", self.mime)?;
        if let Some(millis) = self.captured_at {
            let key = env.new_string("datetaken")?;
            let millis = env.new_object("java/lang/Long", "(J)V", &[millis.into()])?;
            env.call_method(
                &values,
                "put",
                "(Ljava/lang/String;Ljava/lang/Long;)V",
                &[(&key).into(), (&millis).into()],
            )?;
        }
        Ok(values)
    }

    /// `MediaStore.Images/Video.Media.getContentUri(volume)`
    fn collection<'local>(
        &self,
        env: &mut JNIEnv<'local>,
        volume: &str,
    ) -> JniResult<JObject<'local>> {
        let class = match self.kind {
            Kind::Image => "android/provider/MediaStore$Images$Media",
            Kind::Video => "android/provider/MediaStore$Video$Media",
        };
        let volume = env.new_string(volume)?;
        env.call_static_method(
            class,
            "getContentUri",
            "(Ljava/lang/String;)Landroid/net/Uri;",
            &[(&volume).into()],
        )?
        .l()
    }
}

/// 相机不带时区，按手机当前时区理解。
fn epoch_millis(text: &str) -> Option<i64> {
    let millis = nsh::with_env(|env| {
        let text = env.new_string(text)?;
        let local = env
            .call_static_method(
                "java/time/LocalDateTime",
                "parse",
                "(Ljava/lang/CharSequence;)Ljava/time/LocalDateTime;",
                &[(&text).into()],
            )?
            .l()?;
        let zone = env
            .call_static_method(
                "java/time/ZoneId",
                "systemDefault",
                "()Ljava/time/ZoneId;",
                &[],
            )?
            .l()?;
        let zoned = env
            .call_method(
                &local,
                "atZone",
                "(Ljava/time/ZoneId;)Ljava/time/ZonedDateTime;",
                &[(&zone).into()],
            )?
            .l()?;
        let instant = env
            .call_method(&zoned, "toInstant", "()Ljava/time/Instant;", &[])?
            .l()?;
        env.call_method(&instant, "toEpochMilli", "()J", &[])?.j()
    });
    match millis {
        Ok(millis) => Some(millis),
        Err(_) => {
            log::warn!("拍摄时间认不出来，改用文件自带的：{text}");
            None
        }
    }
}

fn put_string(env: &mut JNIEnv<'_>, values: &JObject<'_>, key: &str, value: &str) -> JniResult<()> {
    let key = env.new_string(key)?;
    let value = env.new_string(value)?;
    env.call_method(
        values,
        "put",
        "(Ljava/lang/String;Ljava/lang/String;)V",
        &[(&key).into(), (&value).into()],
    )
    .map(drop)
}

fn put_int(env: &mut JNIEnv<'_>, values: &JObject<'_>, key: &str, value: i32) -> JniResult<()> {
    let key = env.new_string(key)?;
    let value = env.new_object("java/lang/Integer", "(I)V", &[value.into()])?;
    env.call_method(
        values,
        "put",
        "(Ljava/lang/String;Ljava/lang/Integer;)V",
        &[(&key).into(), (&value).into()],
    )
    .map(drop)
}

fn resolver<'local>(env: &mut JNIEnv<'local>) -> JniResult<JObject<'local>> {
    env.call_method(
        context(),
        "getContentResolver",
        "()Landroid/content/ContentResolver;",
        &[],
    )?
    .l()
}

fn insert(
    env: &mut JNIEnv<'_>,
    collection: &JObject<'_>,
    values: &JObject<'_>,
) -> JniResult<(GlobalRef, String)> {
    let resolver = resolver(env)?;
    let uri = env
        .call_method(
            &resolver,
            "insert",
            "(Landroid/net/Uri;Landroid/content/ContentValues;)Landroid/net/Uri;",
            &[collection.into(), values.into()],
        )?
        .l()?;
    if uri.is_null() {
        return Err(Error::NullPtr("ContentResolver.insert"));
    }
    let text: JString<'_> = env
        .call_method(&uri, "toString", "()Ljava/lang/String;", &[])?
        .l()?
        .into();
    let text = env.get_string(&text)?.into();
    Ok((env.new_global_ref(uri)?, text))
}

fn open_for_write(uri: &GlobalRef) -> JniResult<File> {
    let fd = nsh::with_env(|env| {
        let resolver = resolver(env)?;
        let mode = env.new_string("w")?;
        let descriptor = env
            .call_method(
                &resolver,
                "openFileDescriptor",
                "(Landroid/net/Uri;Ljava/lang/String;)Landroid/os/ParcelFileDescriptor;",
                &[uri.as_obj().into(), (&mode).into()],
            )?
            .l()?;
        env.call_method(&descriptor, "detachFd", "()I", &[])?.i()
    })?;
    // SAFETY: detachFd 把描述符的所有权交给了我们。
    Ok(unsafe { File::from_raw_fd(fd) })
}

/// 条目现在的文件路径（`_data` 列）。
fn data_path(uri: &GlobalRef) -> JniResult<PathBuf> {
    nsh::with_env(|env| {
        let column = env.new_string("_data")?;
        let columns = env.new_object_array(1, "java/lang/String", &column)?;
        let resolver = resolver(env)?;
        let cursor = env
            .call_method(
                &resolver,
                "query",
                "(Landroid/net/Uri;[Ljava/lang/String;Landroid/os/Bundle;Landroid/os/CancellationSignal;)Landroid/database/Cursor;",
                &[
                    uri.as_obj().into(),
                    (&columns).into(),
                    (&JObject::null()).into(),
                    (&JObject::null()).into(),
                ],
            )?
            .l()?;
        let path = first_string(env, &cursor);
        env.call_method(&cursor, "close", "()V", &[])?;
        path.map(PathBuf::from)
    })
}

fn first_string(env: &mut JNIEnv<'_>, cursor: &JObject<'_>) -> JniResult<String> {
    if !env.call_method(cursor, "moveToFirst", "()Z", &[])?.z()? {
        return Err(Error::NullPtr("Cursor.moveToFirst"));
    }
    let text: JString<'_> = env
        .call_method(cursor, "getString", "(I)Ljava/lang/String;", &[0.into()])?
        .l()?
        .into();
    Ok(env.get_string(&text)?.into())
}

fn publish(uri: &GlobalRef) -> JniResult<()> {
    nsh::with_env(|env| {
        let values = env.new_object("android/content/ContentValues", "()V", &[])?;
        put_int(env, &values, "is_pending", 0)?;
        let resolver = resolver(env)?;
        env.call_method(
            &resolver,
            "update",
            "(Landroid/net/Uri;Landroid/content/ContentValues;Ljava/lang/String;[Ljava/lang/String;)I",
            &[
                uri.as_obj().into(),
                (&values).into(),
                (&JObject::null()).into(),
                (&JObject::null()).into(),
            ],
        )
        .map(drop)
    })
}

fn delete(uri: &GlobalRef) -> JniResult<()> {
    nsh::with_env(|env| {
        let resolver = resolver(env)?;
        env.call_method(
            &resolver,
            "delete",
            "(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I",
            &[
                uri.as_obj().into(),
                (&JObject::null()).into(),
                (&JObject::null()).into(),
            ],
        )
        .map(drop)
    })
}

fn public_dir(env: &mut JNIEnv<'_>, kind: &str) -> JniResult<PathBuf> {
    let kind = env.new_string(kind)?;
    let dir = env
        .call_static_method(
            "android/os/Environment",
            "getExternalStoragePublicDirectory",
            "(Ljava/lang/String;)Ljava/io/File;",
            &[(&kind).into()],
        )?
        .l()?;
    let path: JString<'_> = env
        .call_method(&dir, "getAbsolutePath", "()Ljava/lang/String;", &[])?
        .l()?
        .into();
    Ok(PathBuf::from(String::from(env.get_string(&path)?)))
}

/// 重名时加序号，不覆盖相册里已有的照片。
fn create_unique(dir: &Path, file_name: &str) -> io::Result<(PathBuf, File)> {
    let (stem, extension) = file_name.rsplit_once('.').unwrap_or((file_name, ""));
    let mut path = dir.join(file_name);
    let mut copy = 0;
    loop {
        match File::create_new(&path) {
            Ok(file) => return Ok((path, file)),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                copy += 1;
                path = dir.join(format!("{stem} ({copy}).{extension}"));
            }
            Err(error) => return Err(error),
        }
    }
}
