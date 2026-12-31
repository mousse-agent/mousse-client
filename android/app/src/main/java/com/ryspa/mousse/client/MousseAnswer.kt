package com.ryspa.mousse.client

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall

/**
 * Hands a client's JSON [reply] to the page. `null` is an answer too: "nothing is known of that". Capacitor carries
 * objects only, so it goes as no data, and the page reads that as null again (src/ui/groups/native.ts). Throws on a reply
 * that is neither: one that can't be read must not pass for null.
 */
internal fun PluginCall.answer(reply: String?) = if (reply == null || reply == "null") resolve() else resolve(JSObject(reply))
