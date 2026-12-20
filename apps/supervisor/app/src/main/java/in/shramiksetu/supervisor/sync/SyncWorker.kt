package `in`.shramiksetu.supervisor.sync

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import `in`.shramiksetu.supervisor.di.ServiceLocator
import java.util.concurrent.TimeUnit

/**
 * Background sync.
 *
 * WorkManager rather than a foreground loop, because the phone will be locked
 * in a pocket for most of the day and the sync must survive that, plus reboots
 * and process death.
 */
class SyncWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val repo = ServiceLocator.attendanceRepository(applicationContext)

        // Anything stranded by a crash mid-send goes back in the queue. Safe
        // because the server is idempotent on clientRef.
        repo.recoverStranded()

        val outcome = repo.sync()

        return when {
            // Offline is the normal state on a site, not a failure. Retry with
            // backoff and do not surface anything to the supervisor.
            outcome.offline -> Result.retry()
            outcome.error == "SIGNED_OUT" -> Result.failure()
            outcome.error != null -> Result.retry()
            else -> Result.success()
        }
    }

    companion object {
        const val UNIQUE_PERIODIC = "attendance-sync-periodic"
        const val UNIQUE_EXPEDITED = "attendance-sync-now"
    }
}

/** Schedules sync. Kept separate so the ViewModel does not touch WorkManager. */
class SyncScheduler(private val context: Context) {

    private val networkConstraint = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

    /**
     * Nudge a sync after a mark.
     *
     * KEEP, not REPLACE: marking 48 workers fires 48 nudges in three minutes,
     * and replacing the request each time would restart the backoff and mean
     * nothing ever ran.
     */
    fun requestSync() {
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(networkConstraint)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(
            SyncWorker.UNIQUE_EXPEDITED,
            ExistingWorkPolicy.KEEP,
            request,
        )
    }

    /**
     * A periodic safety net, so a device that never gets an explicit nudge
     * still drains eventually. Fifteen minutes is WorkManager's floor.
     */
    fun schedulePeriodic() {
        val request = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(networkConstraint)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            SyncWorker.UNIQUE_PERIODIC,
            ExistingPeriodicWorkPolicy.KEEP,
            request,
        )
    }
}
