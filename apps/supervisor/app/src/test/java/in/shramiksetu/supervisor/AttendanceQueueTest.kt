package `in`.shramiksetu.supervisor

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import `in`.shramiksetu.supervisor.data.AttendanceRepository
import `in`.shramiksetu.supervisor.data.local.SupervisorDatabase
import `in`.shramiksetu.supervisor.data.local.SyncState
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.AttendanceApi
import `in`.shramiksetu.supervisor.data.remote.AttendanceMarkPayload
import `in`.shramiksetu.supervisor.data.remote.BulkSyncResponse
import `in`.shramiksetu.supervisor.data.remote.SyncItemResult
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

/**
 * The offline queue.
 *
 * These are the assertions that decide whether a worker gets paid for a day he
 * worked. The queue runs against a real (in-memory) Room database rather than
 * a mock, because the uniqueness constraint and the conflict behaviour are
 * the things under test.
 */
@RunWith(RobolectricTestRunner::class)
// A plain Application: the queue has no dependency on SupervisorApp, and
// instantiating the real one would drag in WorkManager for no reason.
@Config(sdk = [33], application = Application::class)
class AttendanceQueueTest {

    private lateinit var db: SupervisorDatabase
    private lateinit var repo: AttendanceRepository
    private lateinit var api: FakeApi

    private val today = AttendanceRepository.today()

    /** An API whose behaviour each test controls. */
    private class FakeApi : AttendanceApi {
        var mode: Mode = Mode.AcceptAll
        val sentBatches = mutableListOf<List<AttendanceMarkPayload>>()

        sealed interface Mode {
            data object AcceptAll : Mode
            data object Offline : Mode
            data object Unauthenticated : Mode
            data class ServerError(val status: Int) : Mode
            data class PerItem(val outcomes: Map<String, String>) : Mode
            /** Accepts, but omits some refs from the response entirely. */
            data class Partial(val respondFor: Set<String>) : Mode
        }

        override suspend fun bulkSync(
            deviceId: String,
            events: List<AttendanceMarkPayload>,
        ): BulkSyncResponse {
            sentBatches += events
            return when (val m = mode) {
                Mode.Offline -> throw ApiError.Offline(IOException("no route to host"))
                Mode.Unauthenticated -> throw ApiError.Unauthenticated
                is Mode.ServerError -> throw ApiError.ServerFault(m.status, null)
                Mode.AcceptAll -> respond(events) { "ACCEPTED" }
                is Mode.PerItem -> respond(events) { m.outcomes[it.clientRef] ?: "ACCEPTED" }
                is Mode.Partial -> {
                    val kept = events.filter { it.clientRef in m.respondFor }
                    respond(kept) { "ACCEPTED" }
                }
            }
        }

        private fun respond(
            events: List<AttendanceMarkPayload>,
            outcome: (AttendanceMarkPayload) -> String,
        ): BulkSyncResponse {
            val results = events.map {
                val o = outcome(it)
                SyncItemResult(
                    clientRef = it.clientRef,
                    deploymentId = it.deploymentId,
                    workDate = it.workDate,
                    outcome = o,
                    eventId = if (o == "ACCEPTED") "srv-${it.clientRef}" else null,
                    errorCode = if (o == "REJECTED") "NOT_FOUND" else null,
                )
            }
            return BulkSyncResponse(
                accepted = results.count { it.outcome == "ACCEPTED" },
                duplicates = results.count { it.outcome == "DUPLICATE" },
                rejected = results.count { it.outcome == "REJECTED" },
                flagged = 0,
                results = results,
            )
        }
    }

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext(),
            SupervisorDatabase::class.java,
        ).allowMainThreadQueries().build()
        api = FakeApi()
        repo = AttendanceRepository(db.attendance(), api, "test-device")
    }

    @After
    fun tearDown() {
        db.close()
    }

    private suspend fun markOne(deployment: String) = repo.mark(
        deploymentId = deployment,
        workerId = "w-$deployment",
        siteId = "site-1",
        workDate = today,
        status = "PRESENT",
        hoursWorked = 8.0,
    )

    @Test
    fun `a mark is written to disk immediately`() = runTest {
        val result = markOne("dep-1")
        assertTrue(result.isSuccess)

        val stored = db.attendance().findFor("dep-1", today)
        assertNotNull(stored)
        assertEquals(SyncState.PENDING, stored!!.syncState)
        // The client ref is minted on the device and is what makes a re-send
        // safe end to end.
        assertTrue(stored.clientRef.isNotBlank())
    }

    @Test
    fun `the same worker cannot be marked twice for one day`() = runTest {
        assertTrue(markOne("dep-1").isSuccess)
        val second = markOne("dep-1")
        assertTrue(second.isFailure)

        // Still exactly one row, and the original is untouched.
        val all = db.attendance().nextBatch(100)
        assertEquals(1, all.size)
    }

    @Test
    fun `going offline keeps every mark and burns no retry budget`() = runTest {
        markOne("dep-1"); markOne("dep-2"); markOne("dep-3")
        api.mode = FakeApi.Mode.Offline

        val outcome = repo.sync()

        assertTrue(outcome.offline)
        val queued = db.attendance().nextBatch(100)
        assertEquals(3, queued.size)
        queued.forEach {
            assertEquals(SyncState.PENDING, it.syncState)
            // Crucially: offline is not a failed attempt. A week underground
            // must not exhaust the retry budget on marks nobody rejected.
            assertEquals(0, it.attempts)
        }
    }

    @Test
    fun `a successful sync settles each mark`() = runTest {
        markOne("dep-1"); markOne("dep-2")

        val outcome = repo.sync()

        assertEquals(2, outcome.accepted)
        assertEquals(0, outcome.rejected)
        val remaining = db.attendance().nextBatch(100)
        assertTrue("nothing should still be pending", remaining.isEmpty())

        val stored = db.attendance().findFor("dep-1", today)!!
        assertEquals(SyncState.SYNCED, stored.syncState)
        assertEquals("srv-${stored.clientRef}", stored.serverEventId)
    }

    @Test
    fun `a duplicate is settled, not retried forever`() = runTest {
        markOne("dep-1")
        val ref = db.attendance().findFor("dep-1", today)!!.clientRef
        api.mode = FakeApi.Mode.PerItem(mapOf(ref to "DUPLICATE"))

        val outcome = repo.sync()

        assertEquals(1, outcome.duplicates)
        assertEquals(SyncState.DUPLICATE, db.attendance().findFor("dep-1", today)!!.syncState)
        assertTrue(db.attendance().nextBatch(100).isEmpty())
    }

    @Test
    fun `one rejected mark does not hold up the rest`() = runTest {
        markOne("dep-1"); markOne("dep-2"); markOne("dep-3")
        val bad = db.attendance().findFor("dep-2", today)!!.clientRef
        api.mode = FakeApi.Mode.PerItem(mapOf(bad to "REJECTED"))

        val outcome = repo.sync()

        assertEquals(2, outcome.accepted)
        assertEquals(1, outcome.rejected)
        // The rejected one is parked for a human, not retried into oblivion.
        assertEquals(SyncState.REJECTED, db.attendance().findFor("dep-2", today)!!.syncState)
        assertEquals(SyncState.SYNCED, db.attendance().findFor("dep-1", today)!!.syncState)
        assertEquals(SyncState.SYNCED, db.attendance().findFor("dep-3", today)!!.syncState)
    }

    @Test
    fun `a mark the server did not mention is retried, never assumed`() = runTest {
        markOne("dep-1"); markOne("dep-2")
        val known = db.attendance().findFor("dep-1", today)!!.clientRef
        api.mode = FakeApi.Mode.Partial(setOf(known))

        repo.sync()

        assertEquals(SyncState.SYNCED, db.attendance().findFor("dep-1", today)!!.syncState)
        // Silence is not consent: dep-2 stays queued rather than being
        // presumed delivered.
        val unmentioned = db.attendance().findFor("dep-2", today)!!
        assertEquals(SyncState.PENDING, unmentioned.syncState)
        assertEquals(1, unmentioned.attempts)
    }

    @Test
    fun `a crash mid-sync returns stranded marks to the queue`() = runTest {
        markOne("dep-1"); markOne("dep-2")
        // Simulate the process dying after marking IN_FLIGHT.
        db.attendance().setState(
            db.attendance().nextBatch(100).map { it.clientRef },
            SyncState.IN_FLIGHT,
        )

        val recovered = repo.recoverStranded()

        assertEquals(2, recovered)
        db.attendance().nextBatch(100).forEach {
            assertEquals(SyncState.PENDING, it.syncState)
        }
    }

    @Test
    fun `a mark that keeps failing is eventually parked for a human`() = runTest {
        markOne("dep-1")
        api.mode = FakeApi.Mode.ServerError(500)

        repeat(AttendanceRepository.MAX_ATTEMPTS + 1) { repo.sync() }

        val stored = db.attendance().findFor("dep-1", today)!!
        assertEquals(SyncState.REJECTED, stored.syncState)
        // And it no longer blocks the batch behind it.
        assertTrue(db.attendance().nextBatch(100).none { it.clientRef == stored.clientRef })
    }

    @Test
    fun `signing out keeps the queue intact`() = runTest {
        markOne("dep-1")
        api.mode = FakeApi.Mode.Unauthenticated

        val outcome = repo.sync()

        assertEquals("SIGNED_OUT", outcome.error)
        assertEquals(SyncState.PENDING, db.attendance().findFor("dep-1", today)!!.syncState)
    }

    @Test
    fun `an absent day records no hours`() = runTest {
        repo.mark(
            deploymentId = "dep-9",
            workerId = "w-9",
            siteId = "site-1",
            workDate = today,
            status = "ABSENT",
            hoursWorked = 0.0,
            absenceReason = "Did not report",
        )
        val stored = db.attendance().findFor("dep-9", today)!!
        assertEquals("ABSENT", stored.status)
        assertEquals(0.0, stored.hoursWorked, 0.0)
        assertEquals("Did not report", stored.absenceReason)
    }

    @Test
    fun `a mark without a GPS fix is still valid`() = runTest {
        markOne("dep-1")
        val stored = db.attendance().findFor("dep-1", today)!!
        assertNull(stored.geoLat)
        assertNull(stored.geoLon)

        // And it syncs perfectly well. A worker must never lose a day because
        // the phone could not see the sky under a concrete slab.
        val outcome = repo.sync()
        assertEquals(1, outcome.accepted)
    }

    @Test
    fun `a whole gang marked offline drains in one batch when signal returns`() = runTest {
        // 48 workers, the realistic gang size from the product spec.
        api.mode = FakeApi.Mode.Offline
        repeat(48) { markOne("dep-$it") }
        repo.sync()
        assertEquals(48, db.attendance().nextBatch(500).size)

        api.mode = FakeApi.Mode.AcceptAll
        val outcome = repo.sync()

        assertEquals(48, outcome.accepted)
        assertTrue(db.attendance().nextBatch(500).isEmpty())

        // The whole gang travels in ONE request per attempt, never 48 — the
        // supervisor pays for the data, and 48 round trips on a weak signal
        // is the difference between syncing and not.
        assertTrue("no batch should be partial", api.sentBatches.all { it.size == 48 })
        // Two attempts: the offline one, then the one that landed.
        assertEquals(2, api.sentBatches.size)
    }
}
