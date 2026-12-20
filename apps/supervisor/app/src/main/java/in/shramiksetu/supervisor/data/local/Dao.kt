package `in`.shramiksetu.supervisor.data.local

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.TypeConverter
import androidx.room.TypeConverters
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.flow.Flow

@Dao
interface AttendanceDao {

    /**
     * Queue a mark.
     *
     * ABORT on conflict, not REPLACE. The unique index is on
     * (deploymentId, workDate), so a conflict means this worker is already
     * marked for that day — silently overwriting would let a second tap
     * change a record the supervisor thinks is settled.
     */
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun enqueue(mark: QueuedAttendance)

    @Query("SELECT * FROM queued_attendance WHERE deploymentId = :deploymentId AND workDate = :workDate LIMIT 1")
    suspend fun findFor(deploymentId: String, workDate: String): QueuedAttendance?

    @Query("SELECT * FROM queued_attendance WHERE workDate = :workDate")
    fun observeForDate(workDate: String): Flow<List<QueuedAttendance>>

    /**
     * The next batch to send.
     *
     * Ordered oldest first so a long offline stretch drains in the order it
     * happened. REJECTED is excluded — retrying it forever would bury the
     * batch behind something a human has to look at.
     */
    @Query(
        """
        SELECT * FROM queued_attendance
         WHERE syncState IN ('PENDING', 'IN_FLIGHT')
         ORDER BY capturedAt ASC
         LIMIT :limit
        """,
    )
    suspend fun nextBatch(limit: Int): List<QueuedAttendance>

    @Query("SELECT COUNT(*) FROM queued_attendance WHERE syncState IN ('PENDING','IN_FLIGHT')")
    fun observePendingCount(): Flow<Int>

    @Query("SELECT COUNT(*) FROM queued_attendance WHERE syncState = 'REJECTED'")
    fun observeRejectedCount(): Flow<Int>

    @Query("SELECT * FROM queued_attendance WHERE syncState = 'REJECTED' ORDER BY capturedAt DESC")
    fun observeRejected(): Flow<List<QueuedAttendance>>

    @Query("UPDATE queued_attendance SET syncState = :state WHERE clientRef IN (:refs)")
    suspend fun setState(refs: List<String>, state: SyncState)

    @Query(
        """
        UPDATE queued_attendance
           SET syncState = :state,
               serverEventId = :serverEventId,
               anomalyFlags = :anomalyFlags,
               lastError = NULL,
               lastAttemptAt = :now
         WHERE clientRef = :ref
        """,
    )
    suspend fun markSynced(
        ref: String,
        state: SyncState,
        serverEventId: String?,
        anomalyFlags: String?,
        now: Long,
    )

    @Query(
        """
        UPDATE queued_attendance
           SET syncState = :state,
               attempts = attempts + 1,
               lastError = :error,
               lastAttemptAt = :now
         WHERE clientRef = :ref
        """,
    )
    suspend fun markFailed(ref: String, state: SyncState, error: String?, now: Long)

    /**
     * Recover marks abandoned in flight.
     *
     * If the process dies mid-sync a row can be stranded as IN_FLIGHT. Since
     * the server is idempotent on clientRef, re-sending is safe and losing the
     * mark is not — so anything stuck is returned to PENDING on startup.
     */
    @Query("UPDATE queued_attendance SET syncState = 'PENDING' WHERE syncState = 'IN_FLIGHT'")
    suspend fun requeueStranded(): Int

    /** Synced marks are kept a few days so a supervisor can see they landed. */
    @Query("DELETE FROM queued_attendance WHERE syncState IN ('SYNCED','DUPLICATE') AND lastAttemptAt < :before")
    suspend fun purgeSyncedBefore(before: Long): Int
}

@Dao
interface RosterDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertWorkers(workers: List<CachedWorker>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertGangs(gangs: List<CachedGang>)

    @Query("SELECT * FROM cached_gang ORDER BY name")
    fun observeGangs(): Flow<List<CachedGang>>

    @Query("SELECT * FROM cached_worker WHERE gangId = :gangId ORDER BY fullName")
    fun observeWorkersInGang(gangId: String): Flow<List<CachedWorker>>

    @Query("SELECT COUNT(*) FROM cached_worker")
    suspend fun workerCount(): Int

    @Query("DELETE FROM cached_worker WHERE gangId = :gangId")
    suspend fun clearGang(gangId: String)
}

@Dao
interface SessionDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun save(session: Session)

    @Query("SELECT * FROM session WHERE id = 1")
    suspend fun current(): Session?

    @Query("SELECT * FROM session WHERE id = 1")
    fun observe(): Flow<Session?>

    @Query("UPDATE session SET accessToken = :access, refreshToken = :refresh, accessExpiresAt = :expiresAt WHERE id = 1")
    suspend fun updateTokens(access: String, refresh: String, expiresAt: Long)

    @Query("DELETE FROM session")
    suspend fun clear()
}

class Converters {
    @TypeConverter fun toSyncState(value: String): SyncState = SyncState.valueOf(value)
    @TypeConverter fun fromSyncState(state: SyncState): String = state.name
}

/**
 * Schema history.
 *
 * Migrations are written out rather than falling back to a destructive
 * rebuild: the queue can hold a day of unsynced attendance, and wiping it on
 * a version bump would silently lose wages somebody has already worked for.
 */
object Migrations {
    /** v2 — session carries workerId, so a worker can be shown their own ledger. */
    val MIGRATION_1_2 = object : Migration(1, 2) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE session ADD COLUMN workerId TEXT")
        }
    }

    val ALL = arrayOf(MIGRATION_1_2)
}

@Database(
    entities = [CachedWorker::class, CachedGang::class, QueuedAttendance::class, Session::class],
    version = 2,
    exportSchema = true,
)
@TypeConverters(Converters::class)
abstract class SupervisorDatabase : RoomDatabase() {
    abstract fun attendance(): AttendanceDao
    abstract fun roster(): RosterDao
    abstract fun session(): SessionDao
}
