package tech.dongdongbh.mindwtr.pilot.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class LegacyRnStoreGuardTest {

    @Test fun aFailedRkStorageCopyThrowsAndLeavesRnFilesAndNoPartialCopy() {
        val dataDir = Files.createTempDirectory("rn-guard").toFile()
        try {
            val rkStorage = File(dataDir, "databases/RKStorage").apply { parentFile!!.mkdirs(); writeBytes(byteArrayOf(1, 2, 3)) }
            val wal = File(dataDir, "databases/RKStorage-wal").apply { writeBytes(byteArrayOf(4, 5)) }

            File(dataDir, "files").mkdirs()
            File(dataDir, "files/SQLite").writeText("not a folder")
            val failed = runCatching { LegacyRnStoreGuard.checkpointRnState(dataDir) }
            assertTrue(failed.isFailure)
            assertArrayEquals(byteArrayOf(1, 2, 3), rkStorage.readBytes())
            assertArrayEquals(byteArrayOf(4, 5), wal.readBytes())
            assertFalse(File(dataDir, "files/SQLite/RKStorage.prewrite").exists())
            assertFalse(File(dataDir, "files/SQLite/RKStorage.prewrite.building").exists())
        } finally {
            dataDir.deleteRecursively()
        }
    }

    private fun withDataDir(test: (File) -> Unit) {
        val dataDir = Files.createTempDirectory("rn-guard").toFile()
        try { test(dataDir) } finally { dataDir.deleteRecursively() }
    }

    private fun blockedScratch(dataDir: File): File =
        File(File(dataDir, "cache").apply { writeText("not a folder") }, "legacy-rn-guard")

    @Test fun aCopyThatCannotBeWrittenIsReportedAsStorageNotCorruption() = withDataDir { dataDir ->
        File(dataDir, "files/SQLite").mkdirs()
        File(dataDir, "files/SQLite/mindwtr.db").writeBytes(byteArrayOf(1, 2, 3))
        assertEquals("storage-unavailable", LegacyRnStoreGuard.inspect(dataDir, blockedScratch(dataDir)).blocked)

        File(dataDir, "databases").mkdirs()
        File(dataDir, "databases/RKStorage").writeBytes(byteArrayOf(1, 2, 3))
        assertEquals("storage-unavailable", LegacyRnStoreGuard.inspect(dataDir, blockedScratch(dataDir)).blocked)
    }
}
