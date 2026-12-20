package `in`.shramiksetu.supervisor.data

import `in`.shramiksetu.supervisor.data.local.Session
import `in`.shramiksetu.supervisor.data.local.SessionDao
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.AuthApi
import `in`.shramiksetu.supervisor.data.remote.TokenResponse
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

sealed interface LoginStep {
    data class CodeSent(
        val challengeId: String,
        val channel: String?,
        val usedFallback: Boolean,
        val expiresInSec: Int,
        /** Development builds only, so a tester need not wait for an SMS. */
        val devCode: String?,
    ) : LoginStep

    data class Failed(val message: String, val retryAfterHint: Boolean = false) : LoginStep
}

/**
 * Session and tokens.
 *
 * The access token lives fifteen minutes. A supervisor marking a 50-worker
 * gang will cross that boundary mid-task, so refresh has to be silent — being
 * bounced to a login screen halfway through a gang is exactly the experience
 * that sends someone back to the paper register.
 */
class SessionRepository(
    private val dao: SessionDao,
    private val api: AuthApi,
    private val deviceId: String,
) {
    companion object {
        /**
         * Refresh this far ahead of expiry. Generous, because a request that
         * starts valid can arrive expired over a slow site connection.
         */
        const val REFRESH_MARGIN_MS = 120_000L
    }

    /** Serialises refresh: fifty queued requests must not fire fifty refreshes. */
    private val refreshLock = Mutex()

    fun observeSession(): Flow<Session?> = dao.observe()

    suspend fun currentSession(): Session? = dao.current()

    suspend fun isSignedIn(): Boolean = dao.current() != null

    /** Step one: ask for a code. */
    suspend fun requestCode(mobile: String, preferVoice: Boolean): LoginStep = try {
        val res = api.requestOtp(mobile, preferVoice)
        LoginStep.CodeSent(
            challengeId = res.challengeId,
            channel = res.channel,
            usedFallback = res.usedFallback,
            expiresInSec = res.expiresInSec,
            devCode = res.devCode,
        )
    } catch (e: ApiError.Offline) {
        LoginStep.Failed("No internet. Move to where you have signal and try again.")
    } catch (e: ApiError.Rejected) {
        when (e.errorCode) {
            "RATE_LIMITED" -> LoginStep.Failed(
                e.detail ?: "Too many attempts. Please wait a little while.",
                retryAfterHint = true,
            )
            else -> LoginStep.Failed(e.detail ?: "Check the mobile number and try again.")
        }
    } catch (e: ApiError.ServerFault) {
        LoginStep.Failed("Service is unavailable right now. Try again shortly.")
    }

    /** Step two: exchange the code for a session. */
    suspend fun verifyCode(
        challengeId: String,
        code: String,
        fullName: String = "",
    ): Result<Session> = try {
        val tokens = api.verifyOtp(challengeId, code, deviceId)
        Result.success(persist(tokens, fullName))
    } catch (e: ApiError.Offline) {
        Result.failure(IllegalStateException("No internet. Try again where you have signal."))
    } catch (e: ApiError.Rejected) {
        Result.failure(IllegalStateException(e.detail ?: "That code is not right. Try again."))
    } catch (e: ApiError.Unauthenticated) {
        // The server returns one error for a wrong, expired or already-used
        // code, deliberately. Say the same thing to the user.
        Result.failure(IllegalStateException("That code is wrong or has expired."))
    }

    /**
     * A valid access token, refreshing if it is near expiry.
     *
     * Returns null when there is no usable session, which the API client turns
     * into Unauthenticated and the UI turns into a return to the login screen.
     */
    suspend fun accessToken(): String? {
        val session = dao.current() ?: return null
        if (System.currentTimeMillis() < session.accessExpiresAt - REFRESH_MARGIN_MS) {
            return session.accessToken
        }
        return refreshLock.withLock {
            // Re-read inside the lock: another caller may have refreshed while
            // this one waited, and refreshing twice would rotate the first
            // result away and trip the server's reuse detection.
            val fresh = dao.current() ?: return@withLock null
            if (System.currentTimeMillis() < fresh.accessExpiresAt - REFRESH_MARGIN_MS) {
                return@withLock fresh.accessToken
            }
            try {
                val tokens = api.refresh(fresh.refreshToken)
                dao.updateTokens(
                    tokens.accessToken,
                    tokens.refreshToken,
                    System.currentTimeMillis() + tokens.expiresInSec * 1000L,
                )
                tokens.accessToken
            } catch (e: ApiError.Offline) {
                // Offline: hand back the existing token anyway. It may still be
                // valid, and a queued sync will simply retry. Signing the user
                // out because the phone is in a basement would be absurd.
                fresh.accessToken
            } catch (e: Exception) {
                // A refused refresh means the token is dead or was reused
                // elsewhere. Clear the session rather than loop.
                dao.clear()
                null
            }
        }
    }

    suspend fun signOut() {
        dao.clear()
    }

    private suspend fun persist(tokens: TokenResponse, fullName: String): Session {
        val session = Session(
            accessToken = tokens.accessToken,
            refreshToken = tokens.refreshToken,
            userId = tokens.principal.userId,
            fullName = fullName,
            role = tokens.principal.role,
            organisationId = tokens.principal.organisationId,
            workerId = tokens.principal.workerId,
            accessExpiresAt = System.currentTimeMillis() + tokens.expiresInSec * 1000L,
        )
        dao.save(session)
        return session
    }
}
