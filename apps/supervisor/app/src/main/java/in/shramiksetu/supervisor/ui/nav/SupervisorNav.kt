package `in`.shramiksetu.supervisor.ui.nav

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import `in`.shramiksetu.supervisor.data.local.Session
import `in`.shramiksetu.supervisor.di.ServiceLocator
import `in`.shramiksetu.supervisor.ui.attendance.AttendanceScreen
import `in`.shramiksetu.supervisor.ui.attendance.AttendanceViewModel
import `in`.shramiksetu.supervisor.ui.gangs.GangListScreen
import `in`.shramiksetu.supervisor.ui.gangs.GangListViewModel
import `in`.shramiksetu.supervisor.ui.login.CodeEntryScreen
import `in`.shramiksetu.supervisor.ui.login.LoginViewModel
import `in`.shramiksetu.supervisor.ui.login.MobileEntryScreen
import `in`.shramiksetu.supervisor.ui.oversight.OversightScreen
import `in`.shramiksetu.supervisor.ui.oversight.OversightViewModel
import `in`.shramiksetu.supervisor.ui.worker.MyWorkScreen
import `in`.shramiksetu.supervisor.ui.worker.MyWorkViewModel
import kotlinx.coroutines.launch
import java.net.URLDecoder
import java.net.URLEncoder

object Routes {
    const val MOBILE = "login/mobile"
    const val CODE = "login/code"
    const val GANGS = "gangs"
    const val MY_WORK = "my-work"
    const val OVERSIGHT = "oversight"
    const val UNSUPPORTED = "unsupported"
    const val ATTENDANCE = "attendance/{gangId}/{gangName}/{siteId}"

    fun attendance(gangId: String, gangName: String, siteId: String): String =
        "attendance/$gangId/${URLEncoder.encode(gangName, "UTF-8")}/$siteId"
}

/**
 * The whole app, routed by who signed in.
 *
 * One binary serves a supervisor at a site gate, a worker checking what he is
 * owed, and a contractor looking at his own compliance standing. They share a
 * login and essentially nothing else, so the role picks the destination rather
 * than merely hiding menu items on a shared screen.
 *
 * The role is only ever a *display* decision. Authority lives in the token and
 * is enforced per-endpoint on the server, so a tampered client can change what
 * it draws and still not read a row it is not entitled to.
 */
@Composable
fun SupervisorNavHost(navController: NavHostController = rememberNavController()) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    // Read the whole session, not just a boolean: the start destination
    // depends on the role, so a supervisor who signed in yesterday goes
    // straight to their gangs and a worker straight to their wages.
    val session by produceState<SessionProbe>(initialValue = SessionProbe.Loading) {
        value = SessionProbe.Loaded(ServiceLocator.sessionRepository(context).currentSession())
    }

    val probe = session
    if (probe !is SessionProbe.Loaded) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
        }
        return
    }

    val stored: Session? = probe.session
    val role = Role.fromWire(stored?.role)

    val loginVm: LoginViewModel = viewModel(
        factory = factory {
            LoginViewModel(
                session = ServiceLocator.sessionRepository(context),
                roster = ServiceLocator.rosterRepository(context),
            )
        },
    )
    val loginState by loginVm.state.collectAsStateWithLifecycle()

    // Signing out has to return to the login screen and clear everything
    // behind it, from whichever home the user was on.
    val signOut: (String) -> Unit = { fromRoute ->
        scope.launch {
            ServiceLocator.sessionRepository(context).signOut()
            navController.navigate(Routes.MOBILE) {
                popUpTo(fromRoute) { inclusive = true }
            }
        }
    }

    NavHost(
        navController = navController,
        startDestination = if (stored != null) role.homeRoute else Routes.MOBILE,
    ) {
        composable(Routes.MOBILE) {
            LaunchedEffect(loginState.challengeId) {
                if (loginState.challengeId != null) navController.navigate(Routes.CODE)
            }
            MobileEntryScreen(loginVm)
        }

        composable(Routes.CODE) {
            LaunchedEffect(loginState.signedIn) {
                if (loginState.signedIn) {
                    // The role is not known until the code is verified, so the
                    // destination is resolved here rather than at graph build.
                    val fresh = ServiceLocator.sessionRepository(context).currentSession()
                    navController.navigate(Role.fromWire(fresh?.role).homeRoute) {
                        // Clear the login stack. Back from a home screen should
                        // leave the app, not return to a code screen whose
                        // challenge has already been consumed.
                        popUpTo(Routes.MOBILE) { inclusive = true }
                    }
                }
            }
            CodeEntryScreen(
                viewModel = loginVm,
                onBack = {
                    loginVm.backToMobile()
                    navController.popBackStack()
                },
            )
        }

        /* ───────────────────────── supervisor ───────────────────────── */

        composable(Routes.GANGS) {
            val vm: GangListViewModel = viewModel(
                factory = factory {
                    GangListViewModel(
                        roster = ServiceLocator.rosterRepository(context),
                        rosterDao = ServiceLocator.database(context).roster(),
                        attendance = ServiceLocator.attendanceRepository(context),
                    )
                },
            )
            GangListScreen(
                viewModel = vm,
                onOpenGang = { gangId, gangName, siteId ->
                    navController.navigate(Routes.attendance(gangId, gangName, siteId))
                },
                onSignOut = { signOut(Routes.GANGS) },
            )
        }

        composable(Routes.ATTENDANCE) { entry ->
            val gangId = entry.arguments?.getString("gangId").orEmpty()
            val gangName = URLDecoder.decode(
                entry.arguments?.getString("gangName").orEmpty(),
                "UTF-8",
            )
            val siteId = entry.arguments?.getString("siteId").orEmpty()

            val vm: AttendanceViewModel = viewModel(
                key = gangId,
                factory = factory {
                    AttendanceViewModel(
                        repo = ServiceLocator.attendanceRepository(context),
                        roster = ServiceLocator.database(context).roster(),
                        scheduler = ServiceLocator.scheduler(context),
                        gangId = gangId,
                        gangName = gangName,
                        siteId = siteId,
                        locationProvider = ServiceLocator.locationProvider(context),
                    )
                },
            )
            AttendanceScreen(
                viewModel = vm,
                onOpenAbsentSheet = { /* absence sheet lands next sprint */ },
            )
        }

        /* ─────────────────────────── worker ─────────────────────────── */

        composable(Routes.MY_WORK) {
            val vm: MyWorkViewModel = viewModel(
                factory = factory {
                    MyWorkViewModel(
                        api = ServiceLocator.api(context),
                        workerId = stored?.workerId,
                        workerName = stored?.fullName.orEmpty(),
                    )
                },
            )
            MyWorkScreen(viewModel = vm, onSignOut = { signOut(Routes.MY_WORK) })
        }

        /* ──────────────── contractor / employer / compliance ─────────── */

        composable(Routes.OVERSIGHT) {
            val vm: OversightViewModel = viewModel(
                factory = factory {
                    OversightViewModel(api = ServiceLocator.api(context))
                },
            )
            OversightScreen(viewModel = vm, onSignOut = { signOut(Routes.OVERSIGHT) })
        }

        /* ───────────────────────── everyone else ────────────────────── */

        composable(Routes.UNSUPPORTED) {
            UnsupportedRoleScreen(
                roleName = stored?.role.orEmpty(),
                onSignOut = { signOut(Routes.UNSUPPORTED) },
            )
        }
    }
}

/**
 * A signed-in role with no screens in this build.
 *
 * Platform administration and the ombudsman desk live on the web console. This
 * says so plainly instead of showing a blank screen — the person holding the
 * phone has done nothing wrong and should be told where to go.
 */
@Composable
private fun UnsupportedRoleScreen(roleName: String, onSignOut: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("Use the web console", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(8.dp))
        Text(
            if (roleName.isBlank()) {
                "This account does not have a role for the mobile app."
            } else {
                "The $roleName role works on the web console, not on the phone."
            },
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(16.dp))
        TextButton(onClick = onSignOut) { Text("Sign out") }
    }
}

/** Distinguishes "still reading the session" from "there is no session". */
private sealed interface SessionProbe {
    data object Loading : SessionProbe
    data class Loaded(val session: Session?) : SessionProbe
}

private fun factory(create: () -> ViewModel) = object : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T = create() as T
}
