package `in`.shramiksetu.supervisor.data

import `in`.shramiksetu.supervisor.data.local.AttendanceDao
import `in`.shramiksetu.supervisor.data.local.QueuedAttendance
import `in`.shramiksetu.supervisor.data.local.SyncState
import `in`.shramiksetu.supervisor.data.remote.AttendanceApi
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.AttendanceMarkPayload
import `in`.shramiksetu.supervisor.data.remote.GeoPayload
import kotlinx.coroutines.flow.Flow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

data class SyncOutcome(
    val accepted: Int = 0,
    val duplicates: Int = 0,
    val rejected: Int = 0,
    val offline: Boolean = false,
    val error: String? = null,
) {
    val didAnything: Boolean get() = accepted + duplicates + rejected > 0
}

/**
 * The attendance queue.
 *
 * Two rules drive everything here:
 *
 *   1. **A mark is written to disk before anything else.** Marking never waits
 *      on a network call, so the screen stays responsive on a site with no
 *      signal — which is the normal case, not the exception.
 *
 *   2. **A mark leaves the queue only on an explicit server outcome.** Not on
 *      a timeout, not on a guess. Losing a mark means a worker is not paid for
 *      a day he worked.
 */
class AttendanceRepository(
    private val dao: AttendanceDao,
    private val api: AttendanceApi,
    private val deviceId: String,
) {
    companion object {
        /** Server caps a batch at 500; stay under it with headroom. */
        const val BATCH_SIZE = 200

        /**
         * Give up retrying after this many attempts and park the row for a
         * human. Something failing twelve times is not a network problem.
         */
        const val MAX_ATTEMPTS = 12

        /** Keep settled rows this long so a supervisor can see they landed. */
        const val SYNCED_RETENTION_MS = 3L * 24 * 60 * 60 * 1000

        private val isoDate = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        private val isoInstant =
            SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }

        /** Local calendar day: a shift belongs to the day it was worked. */
        fun today(now: Long = System.currentTimeMillis()): String = isoDate.format(Date(now))
    }

    fun observeForDate(workDate: String): Flow<List<QueuedAttendance>> =
        dao.observeForDate(workDate)

    fun observePendingCount(): Flow<Int> = dao.observePendingCount()
    fun observeRejectedCount(): Flow<Int> = dao.observeRejectedCount()
    fun observeRejected(): Flow<List<QueuedAttendance>> = dao.observeRejected()

    /**
     * Record a mark locally. Returns immediately; nothing here touches the
     * network.
     *
     * The clientRef is minted here and never changes, which is what makes a
     * re-send safe end to end.
     */
    suspend fun mark(
        deploymentId: String,
        workerId: String,
        siteId: String,
        workDate: String,
        status: String,
        hoursWorked: Double,
        overtimeHours: Double = 0.0,
        absenceReason: String? = null,
        lat: Double? = null,
        lon: Double? = null,
        accuracyM: Float? = null,
        livenessPhotoPath: String? = null,
    ): Result<QueuedAttendance> {
        val existing = dao.findFor(deploymentId, workDate)
        if (existing != null) {
            return Result.failure(
                IllegalStateException("Already marked for $workDate"),
            )
        }
        val mark = QueuedAttendance(
            clientRef = UUID.randomUUID().toString(),
            deploymentId = deploymentId,
            workerId = workerId,
            siteId = siteId,
            workDate = workDate,
            status = status,
            hoursWorked = hoursWorked,
            overtimeHours = overtimeHours,
            absenceReason = absenceReason,
            capturedAt = System.currentTimeMillis(),
            deviceId = deviceId,
            geoLat = lat,
            geoLon = lon,
            geoAccuracyM = accuracyM,
            livenessPhotoPath = livenessPhotoPath,
        )
        return runCatching {
            dao.enqueue(mark)
            mark
        }
    }

    /** Return anything stranded mid-flight by a crash. Called at startup. */
    suspend fun recoverStranded(): Int = dao.requeueStranded()

    /**
     * Push queued marks.
     *
     * Idempotent by construction: every event carries its clientRef, so a
     * batch interrupted after the server committed but before we recorded the
     * result simply comes back as DUPLICATE next time.
     */
    suspend fun sync(): SyncOutcome {
        val batch = dao.nextBatch(BATCH_SIZE)
        if (batch.isEmpty()) return SyncOutcome()

        val sendable = batch.filter { it.attempts < MAX_ATTEMPTS }
        val exhausted = batch.filter { it.attempts >= MAX_ATTEMPTS }
        if (exhausted.isNotEmpty()) {
            dao.setState(exhausted.map { it.clientRef }, SyncState.REJECTED)
        }
        if (sendable.isEmpty()) {
            return SyncOutcome(rejected = exhausted.size)
        }

        dao.setState(sendable.map { it.clientRef }, SyncState.IN_FLIGHT)

        val payloads = sendable.map { it.toPayload() }
        val now = System.currentTimeMillis()

        val response = try {
            api.bulkSync(deviceId, payloads)
        } catch (e: ApiError.Offline) {
            // Expected on a site. Put everything back and try later; do NOT
            // count this as an attempt, or a week underground would exhaust
            // the retry budget on rows that were never actually rejected.
            dao.setState(sendable.map { it.clientRef }, SyncState.PENDING)
            return SyncOutcome(offline = true)
        } catch (e: ApiError.Unauthenticated) {
            dao.setState(sendable.map { it.clientRef }, SyncState.PENDING)
            return SyncOutcome(error = "SIGNED_OUT")
        } catch (e: ApiError.ServerFault) {
            sendable.forEach {
                dao.markFailed(it.clientRef, SyncState.PENDING, "server ${e.status}", now)
            }
            return SyncOutcome(error = "SERVER_${e.status}")
        } catch (e: ApiError.Rejected) {
            sendable.forEach {
                dao.markFailed(it.clientRef, SyncState.PENDING, e.errorCode ?: "rejected", now)
            }
            return SyncOutcome(error = e.errorCode ?: "REJECTED")
        }

        val byRef = response.results.associateBy { it.clientRef }
        var accepted = 0
        var duplicates = 0
        var rejected = exhausted.size

        for (mark in sendable) {
            when (val result = byRef[mark.clientRef]) {
                null -> {
                    // The server did not mention it. Retry rather than assume.
                    dao.markFailed(mark.clientRef, SyncState.PENDING, "no result returned", now)
                }
                else -> when (result.outcome) {
                    "ACCEPTED" -> {
                        accepted++
                        dao.markSynced(
                            mark.clientRef, SyncState.SYNCED, result.eventId,
                            result.anomalyFlags.takeIf { it.isNotEmpty() }?.joinToString(","),
                            now,
                        )
                    }
                    "DUPLICATE" -> {
                        // Already on the server — a previous attempt landed.
                        duplicates++
                        dao.markSynced(mark.clientRef, SyncState.DUPLICATE, null, null, now)
                    }
                    else -> {
                        rejected++
                        // A stale deployment id or an ended engagement will
                        // never succeed. Park it for a human rather than
                        // retrying forever.
                        dao.markFailed(
                            mark.clientRef,
                            SyncState.REJECTED,
                            result.errorCode ?: "rejected",
                            now,
                        )
                    }
                }
            }
        }

        dao.purgeSyncedBefore(now - SYNCED_RETENTION_MS)
        return SyncOutcome(accepted = accepted, duplicates = duplicates, rejected = rejected)
    }

    private fun QueuedAttendance.toPayload() = AttendanceMarkPayload(
        clientRef = clientRef,
        deploymentId = deploymentId,
        workDate = workDate,
        status = status,
        hoursWorked = hoursWorked,
        overtimeHours = overtimeHours,
        capturedAt = isoInstant.format(Date(capturedAt)),
        deviceId = deviceId,
        geo = if (geoLat != null && geoLon != null) {
            GeoPayload(lon = geoLon, lat = geoLat, accuracyM = geoAccuracyM)
        } else {
            null
        },
        absenceReason = absenceReason,
        livenessRef = livenessRef,
    )
}
