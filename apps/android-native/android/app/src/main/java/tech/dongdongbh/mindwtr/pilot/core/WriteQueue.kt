package tech.dongdongbh.mindwtr.pilot.core


internal class WriteQueue<T : Any>(private val isWrite: (T) -> Boolean) {
    private var running: T? = null
    private val waiting = ArrayDeque<T>()


    fun admit(call: T): Boolean {
        if (!isWrite(call)) return true
        if (running != null) {
            waiting.addLast(call)
            return false
        }
        running = call
        return true
    }


    fun ended(call: T): T? {
        if (call !== running) return null
        running = waiting.removeFirstOrNull()
        return running
    }


    fun runAdmitted(call: T, start: (T) -> Unit, failed: (T, Throwable) -> Unit, next: (T) -> Unit) {
        try {
            start(call)
        } catch (failure: Throwable) {
            failed(call, failure)
            ended(call)?.let(next)
        }
    }


    fun close(): List<T> = waiting.toList().also {
        waiting.clear()
        running = null
    }
}


internal fun dropUnacceptedWrite(journal: WriteJournal?, entry: WriteJournal.Entry?, accepted: Boolean): Boolean =
    !accepted && entry != null && journal != null && runCatching { journal.settle(entry, null) }.getOrDefault(false)


internal fun <R : Any> answerOrPending(poll: () -> R?, failed: (Exception) -> Unit): R? =
    try { poll() } catch (failure: Exception) { failed(failure); null }
