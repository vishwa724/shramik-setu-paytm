package `in`.shramiksetu.supervisor.data.remote

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/* ─────────────────────────── wire types ─────────────────────────── */

@Serializable
data class OtpRequest(val mobile: String, val preferVoice: Boolean = false)

@Serializable
data class OtpResponse(
    val challengeId: String,
    val expiresInSec: Int,
    val channel: String? = null,
    val usedFallback: Boolean = false,
    val devCode: String? = null,
)

@Serializable
data class VerifyRequest(
    val challengeId: String,
    val code: String,
    val deviceId: String? = null,
)

@Serializable
data class Principal(
    val userId: String,
    val role: String,
    val organisationId: String? = null,
    val workerId: String? = null,
)

@Serializable
data class TokenResponse(
    val accessToken: String,
    val refreshToken: String,
    val expiresInSec: Int,
    val principal: Principal,
)

@Serializable
data class RefreshRequest(val refreshToken: String)

@Serializable
data class GeoPayload(
    val lon: Double,
    val lat: Double,
    val accuracyM: Float? = null,
)

@Serializable
data class AttendanceMarkPayload(
    val clientRef: String,
    val deploymentId: String,
    val workDate: String,
    val status: String,
    val hoursWorked: Double,
    val overtimeHours: Double,
    val capturedAt: String,
    val deviceId: String,
    val geo: GeoPayload? = null,
    val absenceReason: String? = null,
    val livenessRef: String? = null,
)

@Serializable
data class BulkSyncRequest(
    val deviceId: String,
    val events: List<AttendanceMarkPayload>,
)

@Serializable
data class SyncItemResult(
    val clientRef: String? = null,
    val deploymentId: String,
    val workDate: String,
    val outcome: String,
    val eventId: String? = null,
    val anomalyFlags: List<String> = emptyList(),
    val errorCode: String? = null,
    val errorDetail: String? = null,
)

@Serializable
data class BulkSyncResponse(
    val accepted: Int,
    val duplicates: Int,
    val rejected: Int,
    val flagged: Int,
    val results: List<SyncItemResult>,
)

@Serializable
data class Problem(
    val title: String? = null,
    val detail: String? = null,
    val errorCode: String? = null,
    val status: Int? = null,
)

/* Roster: the app's one download, mirroring GET /v1/roster. */

@Serializable
data class RosterWorker(
    /** Attendance is recorded against THIS, not the worker id. */
    val deploymentId: String,
    val workerId: String,
    val shramikId: String,
    val fullName: String,
    val trade: String? = null,
    val skillGrade: String,
    val ratePaise: Long = 0,
    val inductionCompleted: Boolean = false,
)

@Serializable
data class RosterGang(
    val id: String,
    val name: String,
    val trade: String? = null,
    val contractorId: String,
    val contractorName: String,
    val workers: List<RosterWorker> = emptyList(),
)

@Serializable
data class RosterSite(
    val id: String,
    val name: String,
    val district: String,
    val state: String,
    val employerName: String,
    val gangs: List<RosterGang> = emptyList(),
    val unassigned: List<RosterWorker> = emptyList(),
)

@Serializable
data class Roster(
    val sites: List<RosterSite> = emptyList(),
    val workerCount: Int = 0,
    val generatedAt: String? = null,
)

/* ─────────────────────────── errors ─────────────────────────── */

sealed class ApiError : Exception() {
    /** No usable connection. The caller should keep the work queued and retry. */
    data class Offline(override val cause: IOException) : ApiError()

    /** Server said no in a way retrying will not fix. */
    data class Rejected(
        val status: Int,
        val errorCode: String?,
        val detail: String?,
    ) : ApiError()

    /** Token is dead; the caller should refresh or sign in again. */
    data object Unauthenticated : ApiError() {
        private fun readResolve(): Any = Unauthenticated
    }

    /** Server trouble. Retryable. */
    data class ServerFault(val status: Int, val body: String?) : ApiError()
}

/* ─────────────────────────── client ─────────────────────────── */

/**
 * What the attendance queue needs from the network.
 *
 * Narrow on purpose: the repository depends on this, not on the concrete
 * client, so its behaviour can be tested against a stub without a socket.
 */
interface AuthApi {
    suspend fun requestOtp(mobile: String, preferVoice: Boolean): OtpResponse
    suspend fun verifyOtp(challengeId: String, code: String, deviceId: String): TokenResponse
    suspend fun refresh(refreshToken: String): TokenResponse
}

/**
 * What a worker is owed, per wage period.
 *
 * Every field is derived from the ledger rather than stored — the server sums
 * the entries. That is why a worker and a compliance manager looking at the
 * same period cannot be shown different totals.
 */
@Serializable
data class WageBalance(
    val workerId: String,
    val wagePeriod: String,
    val grossEarnedPaise: Long,
    val deductionsPaise: Long,
    val advanceOutstandingPaise: Long,
    val settledPaise: Long,
    val netPayablePaise: Long,
    val netPayableDisplay: String,
)

/** A contractor's standing, as the principal employer sees it. */
@Serializable
data class ContractorScore(
    val contractorId: String,
    val contractorName: String,
    val licenceNumber: String? = null,
    val licenceExpiry: String? = null,
    val activeWorkers: Int,
    val expectedMarks: Int,
    val actualMarks: Int,
    val captureRate: Double? = null,
    val flaggedMarks: Int,
    val unreviewedFlags: Int,
    val minWageBreaches: Int,
    val workersWithoutInduction: Int,
    val score: Double? = null,
)

/** The roster download, isolated so it can be stubbed in tests. */
interface RosterApi {
    suspend fun getRoster(): Roster
}

/** Read-only views behind the worker and oversight screens. */
interface InsightsApi {
    suspend fun wageBalance(workerId: String): List<WageBalance>
    suspend fun contractorScores(from: String, to: String): List<ContractorScore>
}

interface AttendanceApi {
    suspend fun bulkSync(
        deviceId: String,
        events: List<AttendanceMarkPayload>,
    ): BulkSyncResponse
}

/**
 * A thin HTTP client over OkHttp.
 *
 * No Retrofit: the surface is small and this keeps the APK budget and the
 * build simple. Timeouts are deliberately short — a supervisor at a site gate
 * will not wait, and every call has a local fallback.
 */
class ApiClient(
    private val baseUrl: String,
    private val tokenProvider: suspend () -> String?,
    private val onUnauthenticated: suspend () -> Unit = {},
) : AttendanceApi, AuthApi, RosterApi, InsightsApi {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS) // a 500-event batch can be ~150 KB
        .retryOnConnectionFailure(true)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    override suspend fun requestOtp(mobile: String, preferVoice: Boolean): OtpResponse =
        post("v1/auth/otp", OtpRequest(mobile, preferVoice), authenticated = false)

    override suspend fun verifyOtp(
        challengeId: String,
        code: String,
        deviceId: String,
    ): TokenResponse =
        post("v1/auth/verify", VerifyRequest(challengeId, code, deviceId), authenticated = false)

    override suspend fun refresh(refreshToken: String): TokenResponse =
        post("v1/auth/refresh", RefreshRequest(refreshToken), authenticated = false)

    /**
     * Push a batch of marks.
     *
     * Returns 207 with per-item outcomes: a single bad event never rejects the
     * rest, so the caller settles each row on its own result.
     */
    override suspend fun bulkSync(
        deviceId: String,
        events: List<AttendanceMarkPayload>,
    ): BulkSyncResponse =
        post(
            path = "v1/attendance/bulk-sync",
            body = BulkSyncRequest(deviceId, events),
            authenticated = true,
            // The batch itself carries per-event clientRefs, so a whole-batch
            // key only needs to be stable for one attempt.
            idempotencyKey = "batch-$deviceId-${events.firstOrNull()?.clientRef ?: "empty"}",
        )

    /** Everything needed to mark offline, in one request. */
    override suspend fun getRoster(): Roster = get("v1/roster")

    override suspend fun wageBalance(workerId: String): List<WageBalance> =
        get("v1/ledger/workers/$workerId/balance")

    override suspend fun contractorScores(from: String, to: String): List<ContractorScore> =
        get("v1/compliance/contractor-scores?from=$from&to=$to")

    /* ─────────────────────── plumbing ─────────────────────── */

    private suspend inline fun <reified TBody, reified TOut> post(
        path: String,
        body: TBody,
        authenticated: Boolean,
        idempotencyKey: String? = null,
    ): TOut {
        val builder = Request.Builder()
            .url(baseUrl.trimEnd('/') + "/" + path)
            .post(json.encodeToString(body).toRequestBody(jsonMedia))
        idempotencyKey?.let { builder.header("Idempotency-Key", it) }
        if (authenticated) {
            val token = tokenProvider() ?: throw ApiError.Unauthenticated
            builder.header("Authorization", "Bearer $token")
        }
        return execute(builder.build())
    }

    private suspend inline fun <reified TOut> get(path: String): TOut {
        val token = tokenProvider() ?: throw ApiError.Unauthenticated
        val request = Request.Builder()
            .url(baseUrl.trimEnd('/') + "/" + path)
            .header("Authorization", "Bearer $token")
            .get()
            .build()
        return execute(request)
    }

    private suspend inline fun <reified TOut> execute(request: Request): TOut {
        val raw = executeRaw(request)
        return json.decodeFromString(raw)
    }

    fun executeRawBlocking(request: Request): String {
        try {
            http.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (response.isSuccessful) return text

                when (response.code) {
                    401 -> throw ApiError.Unauthenticated
                    in 500..599 -> throw ApiError.ServerFault(response.code, text)
                    else -> {
                        val problem = runCatching {
                            Json { ignoreUnknownKeys = true }.decodeFromString<Problem>(text)
                        }.getOrNull()
                        throw ApiError.Rejected(
                            response.code,
                            problem?.errorCode,
                            problem?.detail ?: problem?.title,
                        )
                    }
                }
            }
        } catch (io: IOException) {
            // No connection, DNS failure, timeout. The caller keeps the work
            // queued; this is the normal state on a site, not an error.
            throw ApiError.Offline(io)
        }
    }

    suspend fun executeRaw(request: Request): String = executeRawBlocking(request)
}
