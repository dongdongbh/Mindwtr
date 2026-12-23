package tech.dongdongbh.mindwtr.pilot.core

import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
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

    private fun reconciledWithBackup(dataDir: File) {
        File(dataDir, "databases").mkdirs()
        BundledSQLiteDriver().open(File(dataDir, "databases/RKStorage").path).use { connection ->
            connection.execSQL("CREATE TABLE catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            connection.execSQL("INSERT INTO catalystLocalStorage VALUES ('mindwtr-data:sqlite-json-reconcile-v1', '1'), ('mindwtr-data', '{\"tasks\":[]}')")
        }
    }

    private fun database(dataDir: File, vararg sql: String) {
        File(dataDir, "files/SQLite").mkdirs()
        BundledSQLiteDriver().open(File(dataDir, "files/SQLite/mindwtr.db").path).use { connection ->
            connection.execSQL("PRAGMA user_version = 1")
            sql.forEach(connection::execSQL)
        }
    }

    private fun preflight(dataDir: File) = LegacyRnStoreGuard.inspect(dataDir, File(dataDir, "cache/legacy-rn-guard")).also { assertEquals(null, it.blocked) }.preflight

    @Test fun reconciledWithAnEmptyDatabaseStillChecksTheBackupBootWillImport() = withDataDir { dataDir ->
        reconciledWithBackup(dataDir)
        database(dataDir, "CREATE TABLE tasks (id TEXT)", "CREATE TABLE projects (id TEXT)")
        assertTrue(preflight(dataDir))
    }

    @Test fun reconciledWithADatabaseWithoutTablesStillChecksTheBackup() = withDataDir { dataDir ->
        reconciledWithBackup(dataDir)
        database(dataDir)
        assertTrue(preflight(dataDir))
    }

    @Test fun reconciledWithARowInAnyCountedTableSkipsTheCheck() = withDataDir { dataDir ->
        reconciledWithBackup(dataDir)
        database(dataDir, "CREATE TABLE tasks (id TEXT)", "CREATE TABLE settings (id TEXT)", "INSERT INTO settings VALUES ('s')")
        assertFalse(preflight(dataDir))
    }

    private fun nativeCheckpoint(dataDir: File) = File(dataDir, "files/SQLite/mindwtr.db.prewrite").writeBytes(byteArrayOf(0))

    @Test fun afterTheNativeCheckpointExistsTheGuardNoLongerCopiesTheDatabase() = withDataDir { dataDir ->
        database(dataDir, "CREATE TABLE tasks (id TEXT)", "INSERT INTO tasks VALUES ('t')")
        nativeCheckpoint(dataDir)
        val inspection = LegacyRnStoreGuard.inspect(dataDir, blockedScratch(dataDir))
        assertEquals("no copy is made, so a full disk no longer blocks the start", null, inspection.blocked)
        assertFalse(inspection.preflight)
    }

    @Test fun afterTheNativeCheckpointExistsTheBackupCheckStillSeesWhetherTheDatabaseHasRows() = withDataDir { dataDir ->
        reconciledWithBackup(dataDir)
        database(dataDir, "CREATE TABLE tasks (id TEXT)", "CREATE TABLE settings (id TEXT)")
        nativeCheckpoint(dataDir)
        assertTrue("an empty database still checks the backup", preflight(dataDir))
        database(dataDir, "INSERT INTO settings VALUES ('s')")
        assertFalse("a row skips the check", preflight(dataDir))
    }

    @Test fun afterTheNativeCheckpointExistsAMissingDatabaseStillBlocksAndADamagedOneFailsAtTheNativeCheck() = withDataDir { dataDir ->
        File(dataDir, "files/SQLite").mkdirs()
        nativeCheckpoint(dataDir)
        File(dataDir, "shared_prefs").mkdirs()
        File(dataDir, "shared_prefs/rn.xml").writeText("<map/>")
        assertEquals("database-missing", LegacyRnStoreGuard.inspect(dataDir, File(dataDir, "cache/legacy-rn-guard")).blocked)

        val damaged = File(dataDir, "files/SQLite/mindwtr.db").apply { writeText("not a database") }
        assertTrue("the native integrity check refuses the damaged database", runCatching { SqliteBridge(damaged).ensureRecoveryCheckpoint() }.isFailure)
    }
}
