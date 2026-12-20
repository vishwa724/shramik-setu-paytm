package `in`.shramiksetu.supervisor

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import `in`.shramiksetu.supervisor.data.LoginStep
import `in`.shramiksetu.supervisor.data.SessionRepository
import `in`.shramiksetu.supervisor.data.local.Session
import `in`.shramiksetu.supervisor.data.local.SupervisorDatabase
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.AuthApi
import `in`.shramiksetu.supervisor.data.remote.OtpResponse
import `in`.shramiksetu.supervisor.data.remote.Principal
import `in`.shramiksetu.supervisor.data.remote.TokenResponse
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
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
import java.util.concurrent.atomic.AtomicInteger

/**
 * Session and token refresh.
 *
 * The access token lives fifteen minutes and a supervisor marking a 50-worker
 * gang will cross that boundary mid-task. Being bounced to a login screen
 * halfway through a gang is exactly the experience that sends someone back to
 * the paper register, so refresh has to be silent and correct.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class SessionRepositoryTest {

    private lateinit var db: SupervisorDatabase
    private lateinit var repo: SessionRepository
    private lateinit var api: FakeAuthApi

    private class FakeAuthApi : AuthApi {
        val refreshCalls = AtomicInteger(0)
        var refreshOutcome: Outcome = Outcome.Ok
        var otpOutcome: Outcome = Outcome.Ok

        sealed interface Outcome {
            data object Ok : Outcome
            data object Offline : Outcome
            data object Rejected : Outcome
            data class RateLimited(val detail: String) : Outcome
        }

        override suspend fun requestOtp(mobile: String, preferVoice: Boolean): OtpResponse =
            when (val o = otpOutcome) {
                Outcome.Ok -> OtpResponse(
                    challengeId = "chal-1",
                    expiresInSec = 300,
                    channel = if (preferVoice) "VOICE" else "SMS",
                    devCode = "123456",
                )
                Outcome.Offline -> throw ApiError.Offline(IOException("no signal"))
                is Outcome.RateLimited -> throw ApiError.Rejected(429, "RATE_LIMITED", o.detail)
                Outcome.Rejected -> throw ApiError.Rejected(422, "VALIDATION_FAILED", "bad number")
            }

        override suspend fun verifyOtp(
            challengeId: String,
            code: String,
            deviceId: String,
        ): TokenResponse {
            if (code != "123456") {
                throw ApiError.Rejected(401, "UNAUTHENTICATED", "That code is wrong.")
            }
            return tokens("access-1", "refresh-1")
        }

        override suspend fun refresh(refreshToken: String): TokenResponse {
            val n = refreshCalls.incrementAndGet()
            return when (refreshOutcome) {
                Outcome.Ok -> tokens("access-$n", "refresh-$n")
                Outcome.Offline -> throw ApiError.Offline(IOException("no signal"))
                else -> throw ApiError.Unauthenticated
            }
        }

        private fun tokens(access: String, refresh: String) = TokenResponse(
            accessToken = access,
            refreshToken = refresh,
            expiresInSec = 900,
            principal = Principal(
                userId = "user-1",
                role = "SUPERVISOR",
                organisationId = "org-1",
            ),
        )
    }

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext(),
            SupervisorDatabase::class.java,
        ).allowMainThreadQueries().build()
        api = FakeAuthApi()
        repo = SessionRepository(db.session(), api, "test-device")
    }

    @After
    fun tearDown() = db.close()

    /** A session whose access token expires in `inMs`. */
    private suspend fun seedSession(inMs: Long) {
        db.session().save(
            Session(
                accessToken = "access-0",
                refreshToken = "refresh-0",
                userId = "user-1",
                fullName = "Rakesh Yadav",
                role = "SUPERVISOR",
                organisationId = "org-1",
                accessExpiresAt = System.currentTimeMillis() + inMs,
            ),
        )
    }

    /* ─────────────────── sign in ─────────────────── */

    @Test
    fun `a correct code creates a session`() = runTest {
        val step = repo.requestCode("9810012345", preferVoice = false)
        assertTrue(step is LoginStep.CodeSent)

        val result = repo.verifyCode((step as LoginStep.CodeSent).challengeId, "123456")

        assertTrue(result.isSuccess)
        val stored = db.session().current()
        assertNotNull(stored)
        assertEquals("SUPERVISOR", stored!!.role)
        assertTrue(repo.isSignedIn())
    }

    @Test
    fun `a wrong code leaves no session`() = runTest {
        repo.requestCode("9810012345", preferVoice = false)
        val result = repo.verifyCode("chal-1", "000000")

        assertTrue(result.isFailure)
        assertNull(db.session().current())
    }

    @Test
    fun `asking for a voice call is passed through`() = runTest {
        val step = repo.requestCode("9810012345", preferVoice = true) as LoginStep.CodeSent
        assertEquals("VOICE", step.channel)
    }

    @Test
    fun `being offline at sign-in says so plainly`() = runTest {
        api.otpOutcome = FakeAuthApi.Outcome.Offline
        val step = repo.requestCode("9810012345", preferVoice = false)

        assertTrue(step is LoginStep.Failed)
        // Plain language, not an error code: this is read at a site gate.
        assertTrue((step as LoginStep.Failed).message.contains("No internet"))
    }

    @Test
    fun `a rate limit tells the supervisor to wait rather than retry`() = runTest {
        api.otpOutcome = FakeAuthApi.Outcome.RateLimited("Please wait 15 minutes.")
        val step = repo.requestCode("9810012345", preferVoice = false) as LoginStep.Failed

        assertTrue(step.retryAfterHint)
        assertTrue(step.message.contains("wait"))
    }

    /* ─────────────────── refresh ─────────────────── */

    @Test
    fun `a token with plenty of life is used as is`() = runTest {
        seedSession(inMs = 10 * 60_000)

        assertEquals("access-0", repo.accessToken())
        assertEquals(0, api.refreshCalls.get())
    }

    @Test
    fun `a token near expiry is refreshed before it dies`() = runTest {
        // Inside the two-minute margin: a request that starts valid could
        // otherwise arrive expired over a slow site connection.
        seedSession(inMs = 30_000)

        val token = repo.accessToken()

        assertEquals("access-1", token)
        assertEquals(1, api.refreshCalls.get())
        assertEquals("refresh-1", db.session().current()!!.refreshToken)
    }

    @Test
    fun `fifty concurrent requests trigger exactly one refresh`() = runTest {
        seedSession(inMs = 10_000)

        // Every queued attendance sync asks for a token at once. Refreshing
        // fifty times would rotate the first result away and trip the server's
        // reuse detection, killing the session.
        val tokens = (1..50).map { async { repo.accessToken() } }.awaitAll()

        assertEquals(1, api.refreshCalls.get())
        assertTrue("all callers get the same token", tokens.all { it == tokens.first() })
        assertEquals("access-1", tokens.first())
    }

    @Test
    fun `being offline during refresh keeps the session`() = runTest {
        seedSession(inMs = 10_000)
        api.refreshOutcome = FakeAuthApi.Outcome.Offline

        val token = repo.accessToken()

        // The old token is handed back: it may still be valid, and signing a
        // supervisor out because the phone is in a basement would be absurd.
        assertEquals("access-0", token)
        assertNotNull(db.session().current())
    }

    @Test
    fun `a refused refresh signs the supervisor out`() = runTest {
        seedSession(inMs = 10_000)
        api.refreshOutcome = FakeAuthApi.Outcome.Rejected

        val token = repo.accessToken()

        // A dead or reused refresh token means the session is gone. Clear it
        // rather than loop forever against a server that will keep saying no.
        assertNull(token)
        assertNull(db.session().current())
    }

    @Test
    fun `no session yields no token`() = runTest {
        assertNull(repo.accessToken())
        assertEquals(0, api.refreshCalls.get())
    }

    @Test
    fun `signing out clears the session`() = runTest {
        seedSession(inMs = 10 * 60_000)
        assertTrue(repo.isSignedIn())

        repo.signOut()

        assertNull(db.session().current())
        assertNull(repo.accessToken())
    }
}
