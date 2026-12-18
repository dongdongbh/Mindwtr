package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.assertEquals
import org.junit.Test


class SavedActionTest {
    private class Shell {
        var busy = false
        val posts = ArrayDeque<() -> Unit>()
        val sent = mutableListOf<String>()

        fun ui(block: () -> Unit) { posts.addLast(block) }

        fun whenIdle(block: () -> Unit) { if (busy) ui { whenIdle(block) } else block() }

        fun perform(work: () -> Unit) {
            if (busy) return
            busy = true
            work()
            ui { busy = false }
        }

        fun drain() {
            repeat(100) { posts.removeFirstOrNull()?.invoke() ?: return }
        }
    }

    private fun Shell.saveThenRun() = perform {
        ui {
            runSavedAction(::whenIdle,
                readRevision = { use -> perform { ui { use("revision-after-save") } } },
                send = { revision -> perform { sent += revision } })
        }
    }

    @Test fun theActionChosenBeforeASaveRunsOnceTheSaveFinishes() {
        val shell = Shell()
        shell.saveThenRun()
        shell.drain()

        assertEquals(listOf("revision-after-save"), shell.sent)
    }
}
