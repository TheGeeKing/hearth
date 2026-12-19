//! Calls into the Kotlin side of the Android app (`HearthBridge.kt`) over JNI:
//! Keystore encryption, files bundled in the APK, attachments, and the
//! background service.

use anyhow::{Context, Result, anyhow};
use jni::{
    JNIEnv, JavaVM,
    objects::{JByteArray, JClass, JObject, JValue},
};

const BRIDGE: &str = "io.github.thegeeking.hearth.HearthBridge";

/// Run `f` on a thread attached to the JVM, with the app context and the bridge class.
fn with_bridge<T>(
    f: impl FnOnce(&mut JNIEnv, &JObject, &JClass) -> jni::errors::Result<T>,
) -> Result<T> {
    let android = ndk_context::android_context();
    // SAFETY: the VM and context pointers come from Android and live as long as the app.
    let vm = unsafe { JavaVM::from_raw(android.vm().cast()) }.context("java vm")?;
    let mut env = vm
        .attach_current_thread()
        .context("attach to the java vm")?;
    let context = unsafe { JObject::from_raw(android.context().cast()) };

    let result = (|| {
        // Native threads can't see app classes through `FindClass`: ask the app's loader.
        let loader = env
            .call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
            .l()?;
        let name = env.new_string(BRIDGE)?;
        let class = env
            .call_method(
                &loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&name)],
            )?
            .l()?;
        f(&mut env, &context, &JClass::from(class))
    })();
    if result.is_err() {
        // A Kotlin exception stays pending until cleared, and would poison the next call.
        let _ = env.exception_clear();
    }
    result.map_err(|e| anyhow!("android bridge: {e}"))
}

fn bytes_call(method: &str, input: &[u8]) -> Result<Vec<u8>> {
    with_bridge(|env, _, class| {
        let input = env.byte_array_from_slice(input)?;
        let out = env
            .call_static_method(class, method, "([B)[B", &[JValue::Object(&input)])?
            .l()?;
        env.convert_byte_array(JByteArray::from(out))
    })
}

/// Encrypt with the Android Keystore key.
pub fn seal(plain: &[u8]) -> Result<Vec<u8>> {
    bytes_call("seal", plain)
}

/// Decrypt what [`seal`] produced.
pub fn open(sealed: &[u8]) -> Result<Vec<u8>> {
    bytes_call("open", sealed)
}

/// A file bundled in the APK's assets.
pub fn read_asset(path: &str) -> Result<Option<Vec<u8>>> {
    with_bridge(|env, context, class| {
        let path = env.new_string(path)?;
        let out = env
            .call_static_method(
                class,
                "readAsset",
                "(Landroid/content/Context;Ljava/lang/String;)[B",
                &[JValue::Object(context), JValue::Object(&path)],
            )?
            .l()?;
        if out.is_null() {
            return Ok(None);
        }
        env.convert_byte_array(JByteArray::from(out)).map(Some)
    })
}

/// Whether the webview says which frame sent an IPC message. Without that,
/// Tauri takes every message to come from the app's own page.
pub fn can_identify_frames() -> Result<bool> {
    with_bridge(|env, _, class| {
        env.call_static_method(class, "canIdentifyFrames", "()Z", &[])?
            .z()
    })
}

fn service_call(method: &str) -> Result<()> {
    with_bridge(|env, context, class| {
        env.call_static_method(
            class,
            method,
            "(Landroid/content/Context;)V",
            &[JValue::Object(context)],
        )
        .map(|_| ())
    })
}

/// Keep the app alive in the background so messages keep arriving.
pub fn start_sync_service() -> Result<()> {
    service_call("startSyncService")
}

pub fn stop_sync_service() -> Result<()> {
    service_call("stopSyncService")
}

/// What the Kotlin side knows about push (see `HearthBridge.pushState`).
#[derive(serde::Deserialize, Default)]
pub struct PushState {
    /// Installed UnifiedPush apps.
    pub distributors: Vec<String>,
    /// The one in use.
    pub saved: Option<String>,
    /// Where pushes for this install are sent, once the UnifiedPush app has made one.
    pub endpoint: Option<String>,
    pub error: Option<String>,
}

fn string_of(env: &mut JNIEnv, value: JObject) -> jni::errors::Result<String> {
    let jstr = jni::objects::JString::from(value);
    let text: String = env.get_string(&jstr)?.into();
    Ok(text)
}

pub fn push_state() -> Result<PushState> {
    let json = with_bridge(|env, context, class| {
        let out = env
            .call_static_method(
                class,
                "pushState",
                "(Landroid/content/Context;)Ljava/lang/String;",
                &[JValue::Object(context)],
            )?
            .l()?;
        string_of(env, out)
    })?;
    serde_json::from_str(&json).context("push state")
}

/// Sign up for push with the named UnifiedPush app, or the only one installed.
pub fn enable_push(distributor: Option<&str>) -> Result<()> {
    let problem = with_bridge(|env, context, class| {
        let distributor = match distributor {
            Some(name) => JObject::from(env.new_string(name)?),
            None => JObject::null(),
        };
        let out = env
            .call_static_method(
                class,
                "enablePush",
                "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(context), JValue::Object(&distributor)],
            )?
            .l()?;
        string_of(env, out)
    })?;
    outcome(problem)
}

/// Tell the push receiver which notifications to raise (see `HearthBridge.setPushFilter`).
pub fn set_push_filter(filter: &str) -> Result<()> {
    with_bridge(|env, context, class| {
        let filter = env.new_string(filter)?;
        env.call_static_method(
            class,
            "setPushFilter",
            "(Landroid/content/Context;Ljava/lang/String;)V",
            &[JValue::Object(context), JValue::Object(&filter)],
        )
        .map(|_| ())
    })
}

pub fn disable_push() -> Result<()> {
    service_call("disablePush")
}

/// Turn the "" or problem a Kotlin method returns into a `Result`.
fn outcome(problem: String) -> Result<()> {
    if problem.is_empty() {
        Ok(())
    } else {
        Err(anyhow!(problem))
    }
}

/// Put a file in the phone's Downloads folder. Returns where it ended up: the
/// system renames a file whose name is taken.
pub fn save_to_downloads(name: &str, bytes: &[u8]) -> Result<String> {
    let problem = with_bridge(|env, context, class| {
        let name = env.new_string(name)?;
        let bytes = env.byte_array_from_slice(bytes)?;
        let out = env
            .call_static_method(
                class,
                "saveToDownloads",
                "(Landroid/content/Context;Ljava/lang/String;[B)Ljava/lang/String;",
                &[
                    JValue::Object(context),
                    JValue::Object(&name),
                    JValue::Object(&bytes),
                ],
            )?
            .l()?;
        string_of(env, out)
    })?;
    match problem.strip_prefix("saved:") {
        Some(path) => Ok(path.to_owned()),
        None => Err(anyhow!(problem)),
    }
}

/// Show a file from the app's cache in another app.
pub fn view_file(path: &str) -> Result<()> {
    let problem = with_bridge(|env, context, class| {
        let path = env.new_string(path)?;
        let out = env
            .call_static_method(
                class,
                "viewFile",
                "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(context), JValue::Object(&path)],
            )?
            .l()?;
        string_of(env, out)
    })?;
    outcome(problem)
}

/// Gives rustls-platform-verifier the JVM so HTTPS can check certificates against
/// Android's trust store. Without this the first request (the server picker's
/// "Continue") panics and the app dies. Call once at startup, before any network.
pub fn init_tls() {
    use jni22::{JavaVM, errors::Error, objects::JObject};
    let ctx = ndk_context::android_context();
    // SAFETY: both pointers come from Tauri's own initialisation and live as long as the process.
    let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) };
    let result: Result<(), Error> = vm.attach_current_thread(|env| {
        let context = unsafe { JObject::from_raw(env, ctx.context().cast()) };
        rustls_platform_verifier::android::init_with_env(env, context)
    });
    if let Err(e) = result {
        eprintln!("TLS verifier init failed: {e}");
    }
}

/// The sign-in redirect the browser sent back to the app, if one arrived.
pub fn take_oauth_redirect() -> Result<Option<String>> {
    with_bridge(|env, _context, class| {
        let out = env
            .call_static_method(class, "takeOauth", "()Ljava/lang/String;", &[])?
            .l()?;
        if out.is_null() {
            Ok(None)
        } else {
            string_of(env, out).map(Some)
        }
    })
}
