use jni::{errors::ThrowRuntimeExAndDefault, objects::JObject, EnvUnowned};

// Called on the Android application thread, before constructing a caller.
#[no_mangle]
extern "system" fn Java_com_ryspa_mousse_client_MousseNetTls_initAndroidTls<'local>(
    mut env: EnvUnowned<'local>,
    _receiver: JObject<'local>,
    context: JObject<'local>,
) {
    env.with_env(|env| -> jni::errors::Result<()> {
        if mousse_net_io::init_android_tls(env, context).is_err() {
            env.throw_new(
                jni::jni_str!("java/lang/IllegalStateException"),
                jni::jni_str!("Could not initialize Android TLS"),
            )?;
            return Ok(());
        }
        log_crl_hosts(env);
        Ok(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}

// Logs the revocation list hosts the app's network security config blocks; with any blocked, certificates that name
// no OCSP responder (Let's Encrypt, as on Mousse Plus) fail as revoked. Below API 24 Android can't say (`None`). A
// failed check is logged and never fails startup.
fn log_crl_hosts(env: &mut jni::Env<'_>) {
    let line = match mousse_net_io::android_crl_hosts_blocked(env) {
        Ok(None) => "android tls: can't check CRL hosts on this Android version".to_owned(),
        Ok(Some(blocked)) if blocked.is_empty() => "android tls: CRL hosts allowed".to_owned(),
        Ok(Some(blocked)) => format!("android tls: CRL hosts blocked: {}", blocked.join(", ")),
        Err(e) => {
            // A Java exception behind the error may still be pending; clear it so it isn't thrown into the app's
            // startup.
            env.exception_clear();
            format!("android tls: couldn't check CRL hosts: {e}")
        }
    };
    crate::perf::log(&line);
}
