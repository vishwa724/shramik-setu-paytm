package `in`.shramiksetu.supervisor.ui.attendance

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import `in`.shramiksetu.supervisor.data.AttendanceRepository
import `in`.shramiksetu.supervisor.data.local.RosterDao
import `in`.shramiksetu.supervisor.data.local.SyncState
import `in`.shramiksetu.supervisor.sync.SyncScheduler
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class AttendanceUiState(
    val gangName: String = "",
    val displayDate: String = "",
    val workDate: String = "",
    val workers: List<WorkerTile> = emptyList(),
    val pendingSync: Int = 0,
    val offline: Boolean = false,
    val lastError: String? = null,
)

class AttendanceViewModel(
    private val repo: AttendanceRepository,
    private val roster: RosterDao,
    private val scheduler: SyncScheduler,
    private val gangId: String,
    private val gangName: String,
    private val siteId: String,
    private val locationProvider: suspend () -> Triple<Double, Double, Float>?,
) : ViewModel() {

    private val workDate = AttendanceRepository.today()
    private val offlineFlag = MutableStateFlow(false)

    val state: StateFlow<AttendanceUiState> =
        combine(
            roster.observeWorkersInGang(gangId),
            repo.observeForDate(workDate),
            repo.observePendingCount(),
            offlineFlag,
        ) { workers, queued, pending, offline ->
            val byDeployment = queued.associateBy { it.deploymentId }

            val tiles = workers.map { w ->
                val mark = byDeployment[w.deploymentId]
                WorkerTile(
                    deploymentId = w.deploymentId,
                    workerId = w.workerId,
                    shramikId = w.shramikId,
                    fullName = w.fullName,
                    trade = w.trade,
                    marked = when {
                        mark == null -> MarkState.UNMARKED
                        mark.status == "ABSENT" -> MarkState.ABSENT
                        mark.status == "HALF_DAY" -> MarkState.HALF_DAY
                        mark.syncState == SyncState.SYNCED ||
                            mark.syncState == SyncState.DUPLICATE -> MarkState.SYNCED
                        else -> MarkState.PRESENT
                    },
                )
            }
                // Unmarked first, so the remaining work is always at the top
                // and the supervisor never scrolls hunting for who is left.
                .sortedWith(
                    compareBy(
                        { if (it.marked == MarkState.UNMARKED) 0 else 1 },
                        { it.fullName },
                    ),
                )

            AttendanceUiState(
                gangName = gangName,
                displayDate = workDate,
                workDate = workDate,
                workers = tiles,
                pendingSync = pending,
                offline = offline,
            )
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), AttendanceUiState())

    /**
     * Mark present.
     *
     * Returns as soon as the row is on disk. Location is fetched with a short
     * timeout and is entirely optional: a mark with no GPS is still a valid
     * mark, and waiting for a fix under a concrete slab would stall the loop.
     */
    fun markPresent(worker: WorkerTile) {
        viewModelScope.launch {
            val fix = locationProvider()
            repo.mark(
                deploymentId = worker.deploymentId,
                workerId = worker.workerId,
                siteId = siteId,
                workDate = workDate,
                status = "PRESENT",
                hoursWorked = 8.0,
                lat = fix?.first,
                lon = fix?.second,
                accuracyM = fix?.third,
            )
            scheduler.requestSync()
        }
    }

    fun markAbsent(worker: WorkerTile, reason: String?) {
        viewModelScope.launch {
            repo.mark(
                deploymentId = worker.deploymentId,
                workerId = worker.workerId,
                siteId = siteId,
                workDate = workDate,
                status = "ABSENT",
                hoursWorked = 0.0,
                absenceReason = reason,
            )
            scheduler.requestSync()
        }
    }

    fun markHalfDay(worker: WorkerTile) {
        viewModelScope.launch {
            val fix = locationProvider()
            repo.mark(
                deploymentId = worker.deploymentId,
                workerId = worker.workerId,
                siteId = siteId,
                workDate = workDate,
                status = "HALF_DAY",
                hoursWorked = 4.0,
                lat = fix?.first,
                lon = fix?.second,
                accuracyM = fix?.third,
            )
            scheduler.requestSync()
        }
    }

    fun setOffline(offline: Boolean) {
        offlineFlag.value = offline
    }
}
