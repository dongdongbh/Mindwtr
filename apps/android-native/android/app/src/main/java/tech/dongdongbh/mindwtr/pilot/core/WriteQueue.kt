package tech.dongdongbh.mindwtr.pilot.core

import org.json.JSONObject
import java.io.File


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


    fun <A : Any> expire(call: T, cancel: (T) -> A?, resume: (T, A) -> Unit, stop: (T, Throwable?) -> Unit, next: (T) -> Unit) {
        drainOrStop({ cancel(call) }, { resume(call, it) }, { stop(call, it) }) ?: return
        ended(call)?.let(next)
    }


    fun close(): List<T> = waiting.toList().also {
        waiting.clear()
        running = null
    }
}


internal fun <A : Any> drainOrStop(cancel: () -> A?, resume: (A) -> Unit, stop: (Throwable?) -> Unit): A? {
    val drained = try {
        cancel()?.also(resume)
    } catch (failure: Throwable) {
        stop(failure)
        return null
    }
    if (drained == null) stop(null)
    return drained
}


internal class TimedOut(method: String, val drained: String) : IllegalStateException("Core $method timed out")


internal fun drainedReply(method: String, drained: String, journaled: Boolean): JSONObject =
    JSONObject(drained).takeIf { journaled && it.optBoolean("ok") } ?: throw TimedOut(method, drained)


internal fun endFailedWrite(failure: Throwable, hostStopped: Boolean, settle: (String) -> Unit, drop: () -> Unit) {
    if (failure is TimedOut) settle(failure.drained) else if (!hostStopped) drop()
}


internal fun dropUnacceptedWrite(journal: WriteJournal?, entry: WriteJournal.Entry?, accepted: Boolean): Boolean =
    !accepted && entry != null && journal != null && runCatching { journal.settle(entry, null) }.getOrDefault(false)


internal fun <R : Any> answerOrPending(poll: () -> R?, failed: (Exception) -> Unit): R? =
    try { poll() } catch (failure: Exception) { failed(failure); null }


internal class HostStopRecord(private val file: File) {
    fun save(method: String, cause: String) {
        file.parentFile?.mkdirs()
        file.writeText(JSONObject().put("method", method).put("cause", cause).toString())
    }

    fun take(): JSONObject? {
        if (!file.isFile) return null
        val stop = runCatching { JSONObject(file.readText()) }.getOrNull()
        file.delete()
        return stop?.let { JSONObject().put("method", it.optString("method")).put("cause", it.optString("cause")) }
    }
}
