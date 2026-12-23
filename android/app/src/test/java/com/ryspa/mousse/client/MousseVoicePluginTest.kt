package com.ryspa.mousse.client

import android.content.pm.PackageInstaller
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MousseVoicePluginTest {
    @Test
    fun androidLocksThePillOnlySince15AndOnlyForAnAppInstalledFromAFile() {
        assertTrue(MousseVoicePlugin.restrictsPill(35, PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE))
        assertTrue(MousseVoicePlugin.restrictsPill(36, PackageInstaller.PACKAGE_SOURCE_LOCAL_FILE))
        assertFalse(MousseVoicePlugin.restrictsPill(34, PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE))
        assertFalse(MousseVoicePlugin.restrictsPill(35, PackageInstaller.PACKAGE_SOURCE_STORE))
        assertFalse(MousseVoicePlugin.restrictsPill(35, PackageInstaller.PACKAGE_SOURCE_UNSPECIFIED))
    }
}
