use std::sync::{Mutex, OnceLock};

use jni::objects::{JClass, JString};
use jni::sys::{jboolean, jint, jstring, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;
use would_net::domains::{is_discord_host, DEFAULT_DISCORD_DOMAINS};
use would_net::ip_guard::is_private_or_reserved_ip;
use would_net::proxy::{start_proxy, ProxyConfig, ProxyHandle};
use would_net::tls_split::parse_split_mode;

static PROXY_HANDLE: OnceLock<Mutex<Option<ProxyHandle>>> = OnceLock::new();

fn proxy_slot() -> &'static Mutex<Option<ProxyHandle>> {
    PROXY_HANDLE.get_or_init(|| Mutex::new(None))
}

fn read_jstring(env: &mut JNIEnv, value: JString) -> Option<String> {
    env.get_string(&value).ok().map(|s| s.into())
}

fn default_domains() -> Vec<String> {
    DEFAULT_DISCORD_DOMAINS.iter().map(|s| (*s).to_string()).collect()
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeVersion(
    env: JNIEnv,
    _class: JClass,
) -> jstring {
    match env.new_string(would_net::version()) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeIsPrivateOrReservedIp(
    mut env: JNIEnv,
    _class: JClass,
    ip: JString,
) -> jboolean {
    let Some(raw) = read_jstring(&mut env, ip) else {
        return JNI_TRUE;
    };
    if is_private_or_reserved_ip(&raw) {
        JNI_TRUE
    } else {
        JNI_FALSE
    }
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeIsDiscordHost(
    mut env: JNIEnv,
    _class: JClass,
    host: JString,
) -> jboolean {
    let Some(raw) = read_jstring(&mut env, host) else {
        return JNI_FALSE;
    };
    let domains = default_domains();
    if is_discord_host(&raw, &domains) {
        JNI_TRUE
    } else {
        JNI_FALSE
    }
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeStartProxy(
    mut env: JNIEnv,
    _class: JClass,
    mode: JString,
    split_all_https: jboolean,
) -> jint {
    let mode_str = read_jstring(&mut env, mode).unwrap_or_else(|| "sni_record".to_string());
    let split_mode = parse_split_mode(&mode_str);
    let Ok(mut guard) = proxy_slot().lock() else {
        return -1;
    };
    if let Some(existing) = guard.as_ref() {
        existing.set_split_mode(split_mode);
        return existing.port() as jint;
    }
    let cfg = ProxyConfig {
        listen_host: "127.0.0.1".to_string(),
        listen_port: 0,
        split_mode,
        split_all_https: split_all_https == JNI_TRUE,
        domains: default_domains(),
        external_resolver: None,
    };
    match start_proxy(cfg) {
        Ok(handle) => {
            let port = handle.port() as jint;
            *guard = Some(handle);
            port
        }
        Err(_) => -1,
    }
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeSetSplitMode(
    mut env: JNIEnv,
    _class: JClass,
    mode: JString,
) {
    let Some(mode_str) = read_jstring(&mut env, mode) else {
        return;
    };
    let parsed = parse_split_mode(&mode_str);
    if let Ok(guard) = proxy_slot().lock() {
        if let Some(handle) = guard.as_ref() {
            handle.set_split_mode(parsed);
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeStopProxy(
    _env: JNIEnv,
    _class: JClass,
) {
    if let Ok(mut guard) = proxy_slot().lock() {
        if let Some(mut handle) = guard.take() {
            handle.stop();
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeGetProxyPort(
    _env: JNIEnv,
    _class: JClass,
) -> jint {
    if let Ok(guard) = proxy_slot().lock() {
        if let Some(handle) = guard.as_ref() {
            return handle.port() as jint;
        }
    }
    0
}

#[no_mangle]
pub extern "system" fn Java_xyz_would_discord_WouldNetRustBridge_nativeClearDnsCache(
    _env: JNIEnv,
    _class: JClass,
) -> jint {
    if let Ok(guard) = proxy_slot().lock() {
        if let Some(handle) = guard.as_ref() {
            return handle.clear_dns_cache() as jint;
        }
    }
    0
}
