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
        }
        Ok(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}
