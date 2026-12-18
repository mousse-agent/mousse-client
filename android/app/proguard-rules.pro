# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# mousse-net: reflection (Class.forName), JNI and Capacitor plugin lookups.
-keep class com.ryspa.mousse.client.MousseNetUniffiBackend { *; }
-keep class com.ryspa.mousse.client.MousseNetTls { *; }
-keep class com.ryspa.mousse.client.MousseGroupsUniffiBackend { *; }
-keep class com.ryspa.mousse.client.MousseNetPlugin { *; }
-keep class com.ryspa.mousse.client.MousseLanPlugin { *; }
-keep class com.ryspa.mousse.client.MousseSpeechPlugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class uniffi.mousse_phone_net.** { *; }
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-keep class org.rustls.platformverifier.** { *; }
-keepclasseswithmembernames class * { native <methods>; }
-dontwarn java.awt.**
-dontwarn com.google.gson.annotations.SerializedName
-keep class com.outsystems.plugins.barcode.** { *; }

# Capacitor reads its annotations at run time: @CapacitorPlugin (name and permissions, read by
# getPermissionState), @PluginMethod and @PermissionCallback/@ActivityCallback (found by name through
# reflection). Without the annotation attributes R8 drops them and asking for the microphone crashed.
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep @interface com.getcapacitor.** { *; }
-keep class com.getcapacitor.** { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
