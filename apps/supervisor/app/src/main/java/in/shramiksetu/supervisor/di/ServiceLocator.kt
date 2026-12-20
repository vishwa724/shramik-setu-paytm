package `in`.shramiksetu.supervisor.di

import android.content.Context
import android.provider.Settings
import androidx.room.Room
import `in`.shramiksetu.supervisor.BuildConfig
import android.location.Location
import android.location.LocationManager
import androidx.core.content.ContextCompat
import `in`.shramiksetu.supervisor.data.AttendanceRepository
import `in`.shramiksetu.supervisor.data.RosterRepository
import `in`.shramiksetu.supervisor.data.SessionRepository
import `in`.shramiksetu.supervisor.data.local.SupervisorDatabase
import `in`.shramiksetu.supervisor.data.remote.ApiClient
import `in`.shramiksetu.supervisor.sync.SyncScheduler
import kotlinx.coroutines.runBlocking

/**
 * Manual dependency wiring.
 *
 * No Hilt: the graph is a handful of objects, and skipping another annotation
 * processor keeps both build time and APK size down. The APK budget is 25 MB
 * on a phone whose owner pays for every megabyte of the download.
 */
object ServiceLocator {

    @Volatile private var database: SupervisorDatabase? = null
    @Volatile private var api: ApiClient? = null
    @Volatile private var repo: AttendanceRepository? = null
    @Volatile private var scheduler: SyncScheduler? = null
    @Volatile private var session: SessionRepository? = null
    @Volatile private var roster: RosterRepository? = null

    fun database(context: Context): SupervisorDatabase =
        database ?: synchronized(this) {
            database ?: Room.databaseBuilder(
                context.applicationContext,
                SupervisorDatabase::class.java,
                "shramik-supervisor.db",
            )
                // No destructive migration. The queue may hold a day of
                // unsynced attendance; wiping it on a schema change would
                // silently lose wages. Every version bump ships a migration.
                .addMigrations(*`in`.shramiksetu.supervisor.data.local.Migrations.ALL)
                .build()
                .also { database = it }
        }

    /** Stable per-install identifier, recorded against every mark. */
    fun deviceId(context: Context): String =
        Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
            ?: "unknown-device"

    fun api(context: Context): ApiClient =
        api ?: synchronized(this) {
            api ?: ApiClient(
                baseUrl = BuildConfig.API_BASE_URL,
                // Goes through the session repository, so a token near expiry
                // is refreshed transparently rather than bouncing a supervisor
                // to the login screen halfway through marking a gang.
                tokenProvider = { sessionRepository(context).accessToken() },
            ).also { api = it }
        }

    fun sessionRepository(context: Context): SessionRepository =
        session ?: synchronized(this) {
            session ?: SessionRepository(
                dao = database(context).session(),
                api = api(context),
                deviceId = deviceId(context),
            ).also { session = it }
        }

    fun rosterRepository(context: Context): RosterRepository =
        roster ?: synchronized(this) {
            roster ?: RosterRepository(
                dao = database(context).roster(),
                api = api(context),
            ).also { roster = it }
        }

    /**
     * Best-effort location.
     *
     * Returns null on a refused permission, a disabled provider, or no recent
     * fix — all normal on a site. A mark with no location is still a valid
     * mark; the server flags off-site marking and never blocks it, so nothing
     * here is allowed to fail a mark or make one wait.
     */
    fun locationProvider(context: Context): suspend () -> Triple<Double, Double, Float>? = {
        val granted = ContextCompat.checkSelfPermission(
            context, android.Manifest.permission.ACCESS_COARSE_LOCATION,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED

        if (!granted) {
            null
        } else {
            runCatching {
                val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                val best: Location? = manager.getProviders(true)
                    .mapNotNull { p ->
                        @Suppress("MissingPermission")
                        manager.getLastKnownLocation(p)
                    }
                    .maxByOrNull { it.time }
                best?.let { Triple(it.latitude, it.longitude, it.accuracy) }
            }.getOrNull()
        }
    }

    fun attendanceRepository(context: Context): AttendanceRepository =
        repo ?: synchronized(this) {
            repo ?: AttendanceRepository(
                dao = database(context).attendance(),
                api = api(context),
                deviceId = deviceId(context),
            ).also { repo = it }
        }

    fun scheduler(context: Context): SyncScheduler =
        scheduler ?: synchronized(this) {
            scheduler ?: SyncScheduler(context.applicationContext).also { scheduler = it }
        }

    /** Tests only. */
    fun reset() {
        runBlocking { database?.close() }
        database = null; api = null; repo = null
        scheduler = null; session = null; roster = null
    }
}
