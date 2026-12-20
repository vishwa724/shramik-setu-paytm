package `in`.shramiksetu.supervisor.ui.gangs

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import `in`.shramiksetu.supervisor.data.AttendanceRepository
import `in`.shramiksetu.supervisor.data.RosterRepository
import `in`.shramiksetu.supervisor.data.local.RosterDao
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.ExperimentalCoroutinesApi

data class GangRow(
    val id: String,
    val name: String,
    val siteId: String,
    val siteName: String,
    val workerCount: Int,
    val markedToday: Int,
)

data class GangListUiState(
    val gangs: List<GangRow> = emptyList(),
    val pendingSync: Int = 0,
    val offline: Boolean = false,
    val refreshing: Boolean = false,
)

@OptIn(ExperimentalCoroutinesApi::class)
class GangListViewModel(
    private val roster: RosterRepository,
    private val rosterDao: RosterDao,
    private val attendance: AttendanceRepository,
) : ViewModel() {

    private val workDate = AttendanceRepository.today()
    private val offline = MutableStateFlow(false)
    private val refreshing = MutableStateFlow(false)

    val state: StateFlow<GangListUiState> =
        combine(
            roster.observeGangs().flatMapLatest { gangs ->
                // Count today's marks per gang so the list shows progress at a
                // glance — a supervisor with four gangs needs to know which
                // one he has not done.
                combine(
                    gangs.map { g -> rosterDao.observeWorkersInGang(g.id) }
                        .ifEmpty { listOf(kotlinx.coroutines.flow.flowOf(emptyList())) },
                ) { workerLists ->
                    gangs.mapIndexed { i, g ->
                        g to (workerLists.getOrNull(i)?.size ?: 0)
                    }
                }
            },
            attendance.observeForDate(workDate),
            attendance.observePendingCount(),
            offline,
            refreshing,
        ) { gangsWithCounts, marks, pending, isOffline, isRefreshing ->
            val markedDeployments = marks.map { it.deploymentId }.toSet()
            GangListUiState(
                gangs = gangsWithCounts.map { (gang, count) ->
                    GangRow(
                        id = gang.id,
                        name = gang.name,
                        siteId = gang.siteId,
                        siteName = gang.siteName,
                        workerCount = count,
                        markedToday = marks.count { it.deploymentId in markedDeployments &&
                            marks.any { m -> m.deploymentId == it.deploymentId } },
                    )
                },
                pendingSync = pending,
                offline = isOffline,
                refreshing = isRefreshing,
            )
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), GangListUiState())

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            refreshing.value = true
            val result = roster.refresh()
            offline.value = result.offline
            refreshing.value = false
        }
    }
}
