package `in`.shramiksetu.supervisor.data

import `in`.shramiksetu.supervisor.data.local.CachedGang
import `in`.shramiksetu.supervisor.data.local.CachedWorker
import `in`.shramiksetu.supervisor.data.local.RosterDao
import `in`.shramiksetu.supervisor.data.remote.ApiError
import `in`.shramiksetu.supervisor.data.remote.RosterApi
import kotlinx.coroutines.flow.Flow

data class RosterSyncResult(
    val gangs: Int = 0,
    val workers: Int = 0,
    val offline: Boolean = false,
    val error: String? = null,
)

/**
 * The roster cache.
 *
 * Downloaded when there is signal and kept on the device, because the marking
 * screen has to work when there is none. A stale roster is fine — a worker who
 * joined this morning can be added on the next sync — but an ABSENT roster
 * means the supervisor cannot mark anyone at all.
 */
class RosterRepository(
    private val dao: RosterDao,
    private val api: RosterApi,
) {
    fun observeGangs(): Flow<List<CachedGang>> = dao.observeGangs()

    fun observeWorkers(gangId: String): Flow<List<CachedWorker>> =
        dao.observeWorkersInGang(gangId)

    suspend fun hasCachedRoster(): Boolean = dao.workerCount() > 0

    /**
     * Refresh from the server.
     *
     * On failure the existing cache is left completely untouched: a supervisor
     * with a week-old roster can still work, one with an empty roster cannot.
     */
    suspend fun refresh(): RosterSyncResult {
        val roster = try {
            api.getRoster()
        } catch (e: ApiError.Offline) {
            return RosterSyncResult(offline = true)
        } catch (e: ApiError.Unauthenticated) {
            return RosterSyncResult(error = "SIGNED_OUT")
        } catch (e: Exception) {
            return RosterSyncResult(error = e.message ?: "Could not refresh the worker list")
        }

        val gangs = mutableListOf<CachedGang>()
        val workers = mutableListOf<CachedWorker>()

        for (site in roster.sites) {
            for (gang in site.gangs) {
                gangs += CachedGang(
                    id = gang.id,
                    name = gang.name,
                    trade = gang.trade,
                    siteId = site.id,
                    siteName = site.name,
                    contractorName = gang.contractorName,
                )
                workers += gang.workers.map { it.toCached(site.id, gang.id) }
            }
            // Workers on site but in no gang are still marked, under a synthetic
            // gang so they cannot silently disappear from the screen.
            if (site.unassigned.isNotEmpty()) {
                val id = "unassigned:${site.id}"
                gangs += CachedGang(
                    id = id,
                    name = "Not in a gang",
                    trade = null,
                    siteId = site.id,
                    siteName = site.name,
                    contractorName = "—",
                )
                workers += site.unassigned.map { it.toCached(site.id, id) }
            }
        }

        dao.upsertGangs(gangs)
        dao.upsertWorkers(workers)
        return RosterSyncResult(gangs = gangs.size, workers = workers.size)
    }

    private fun `in`.shramiksetu.supervisor.data.remote.RosterWorker.toCached(
        siteId: String,
        gangId: String,
    ) = CachedWorker(
        deploymentId = deploymentId,
        workerId = workerId,
        shramikId = shramikId,
        fullName = fullName,
        trade = trade,
        skillGrade = skillGrade,
        gangId = gangId,
        siteId = siteId,
        ratePaise = ratePaise,
    )
}
