package `in`.shramiksetu.supervisor.data.local

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Local database.
 *
 * The device is the source of truth until a mark syncs. A supervisor on a
 * basement slab has no signal for hours, and losing a day's attendance means a
 * worker is not paid for a day he worked — so a mark is committed to disk
 * before anything else happens, and only ever leaves the queue once the server
 * has acknowledged it.
 */

/**
 * A worker cached for offline marking.
 *
 * Pulled down when the supervisor has signal and kept until the deployment
 * ends. Without this the marking screen is unusable offline, which is most of
 * the time.
 */
@Entity(
    tableName = "cached_worker",
    indices = [Index("gangId"), Index("deploymentId", unique = true)],
)
data class CachedWorker(
    @PrimaryKey val deploymentId: String,
    val workerId: String,
    val shramikId: String,
    val fullName: String,
    val trade: String?,
    val skillGrade: String,
    val gangId: String?,
    val siteId: String,
    /** Local file path of the cached face photo, if it has been fetched. */
    val photoPath: String? = null,
    /** Server-side rate, shown so a supervisor can spot a wrong engagement. */
    val ratePaise: Long = 0,
    val cachedAt: Long = System.currentTimeMillis(),
)

@Entity(tableName = "cached_gang", indices = [Index("siteId")])
data class CachedGang(
    @PrimaryKey val id: String,
    val name: String,
    val trade: String?,
    val siteId: String,
    val siteName: String,
    val contractorName: String,
    val cachedAt: Long = System.currentTimeMillis(),
)

/** Where a queued mark has got to. */
enum class SyncState {
    /** Written locally, not yet sent. */
    PENDING,

    /** Handed to the sync worker; a crash here returns it to PENDING. */
    IN_FLIGHT,

    /** Server accepted it. Retained briefly so the supervisor can see it landed. */
    SYNCED,

    /** Server already had it — a re-send of something that got through. */
    DUPLICATE,

    /** Server rejected it for a reason retrying will not fix. Needs a human. */
    REJECTED,
}

/**
 * A queued attendance mark.
 *
 * `clientRef` is generated ON THE DEVICE at the moment of marking and never
 * changes. It is what makes a re-send safe: the server treats the same
 * clientRef as the same event, so a sync interrupted halfway can simply run
 * again. Without it, a flaky connection means double-paying or double-counting.
 */
@Entity(
    tableName = "queued_attendance",
    indices = [
        Index("syncState"),
        Index(value = ["deploymentId", "workDate"], unique = true),
    ],
)
data class QueuedAttendance(
    @PrimaryKey val clientRef: String,
    val deploymentId: String,
    val workerId: String,
    val siteId: String,
    /** Calendar day, `yyyy-MM-dd`. A shift belongs to a day, not an instant. */
    val workDate: String,
    val status: String,
    val hoursWorked: Double,
    val overtimeHours: Double,
    val absenceReason: String? = null,

    /** Device clock at the moment of marking. May precede sync by days. */
    val capturedAt: Long,
    val deviceId: String,

    val geoLat: Double? = null,
    val geoLon: Double? = null,
    val geoAccuracyM: Float? = null,

    /** Local path of a sampled liveness selfie, uploaded before the mark. */
    val livenessPhotoPath: String? = null,
    val livenessRef: String? = null,

    @ColumnInfo(defaultValue = "PENDING")
    val syncState: SyncState = SyncState.PENDING,
    val attempts: Int = 0,
    val lastAttemptAt: Long? = null,
    val lastError: String? = null,
    /** Server id once accepted, for support queries. */
    val serverEventId: String? = null,
    /** Anomaly flags the server raised. Advisory — never blocks the wage. */
    val anomalyFlags: String? = null,
)

/** Session state. Kept in the database so a cold start restores it. */
@Entity(tableName = "session")
data class Session(
    @PrimaryKey val id: Int = 1,
    val accessToken: String,
    val refreshToken: String,
    val userId: String,
    val fullName: String,
    val role: String,
    val organisationId: String?,
    /**
     * Set when the signed-in user is also a worker — a worker checking their
     * own wages, or a supervisor who is a member of the gang he marks.
     * Null for staff logins that have no worker record behind them.
     */
    val workerId: String? = null,
    /** Epoch millis at which the access token expires. */
    val accessExpiresAt: Long,
)
