package `in`.shramiksetu.supervisor

import `in`.shramiksetu.supervisor.ui.nav.Role
import `in`.shramiksetu.supervisor.ui.nav.Routes
import `in`.shramiksetu.supervisor.ui.nav.homeRoute
import `in`.shramiksetu.supervisor.ui.oversight.OversightViewModel
import `in`.shramiksetu.supervisor.ui.worker.MyWorkViewModel
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Which screen each role lands on, and what happens to a role we do not know.
 *
 * The routing is a display decision — the server enforces authority per
 * endpoint — but getting it wrong still means handing someone a screen full of
 * actions the API will refuse, which reads as a broken product.
 */
class RoleRoutingTest {

    @Test
    fun `each role lands on its own home`() {
        assertEquals(Routes.GANGS, Role.SUPERVISOR.homeRoute)
        assertEquals(Routes.MY_WORK, Role.WORKER.homeRoute)
        assertEquals(Routes.OVERSIGHT, Role.CONTRACTOR_ADMIN.homeRoute)
        assertEquals(Routes.OVERSIGHT, Role.EMPLOYER_ADMIN.homeRoute)
        assertEquals(Routes.OVERSIGHT, Role.COMPLIANCE_MANAGER.homeRoute)
    }

    @Test
    fun `a supervisor never lands on the worker screen`() {
        // Guards the specific mix-up that would matter: a supervisor is also a
        // worker in this model, and routing him by his worker record rather
        // than his role would strand him on a wages screen at a site gate.
        assertEquals(Routes.GANGS, Role.fromWire("SUPERVISOR").homeRoute)
    }

    @Test
    fun `roles the app has no screens for are told where to go`() {
        // PLATFORM_ADMIN and OMBUDSMAN are real, valid server roles that this
        // build deliberately does not serve. They must not crash or blank.
        assertEquals(Role.UNSUPPORTED, Role.fromWire("PLATFORM_ADMIN"))
        assertEquals(Role.UNSUPPORTED, Role.fromWire("OMBUDSMAN"))
        assertEquals(Routes.UNSUPPORTED, Role.fromWire("PLATFORM_ADMIN").homeRoute)
    }

    @Test
    fun `an unknown or missing role degrades instead of failing`() {
        // A server that adds a role in a release the phone has not caught up
        // with must not brick the app in someone's hand.
        assertEquals(Role.UNSUPPORTED, Role.fromWire("SOMETHING_NEW"))
        assertEquals(Role.UNSUPPORTED, Role.fromWire(null))
        assertEquals(Role.UNSUPPORTED, Role.fromWire(""))
    }

    @Test
    fun `the empty wire name never matches a real role`() {
        // UNSUPPORTED carries an empty wireName as a sentinel. If lookup did
        // not exclude it, an empty role string would match it by value and
        // mask a genuinely unknown role.
        assertEquals("", Role.UNSUPPORTED.wireName)
        assertEquals(Role.UNSUPPORTED, Role.fromWire(""))
    }

    /* ─────────────────── money and figures at the edge ─────────────────── */

    @Test
    fun `paise render as rupees with Indian grouping`() {
        // Money is integer paise everywhere and formatted only here.
        assertEquals("₹0.00", MyWorkViewModel.rupees(0))
        assertEquals("₹1.05", MyWorkViewModel.rupees(105))
        assertEquals("₹700.00", MyWorkViewModel.rupees(70_000))
        assertEquals("₹13,115.00", MyWorkViewModel.rupees(1_311_500))
        // Lakh boundary: 1,00,000 — not 100,000.
        assertEquals("₹1,00,000.00", MyWorkViewModel.rupees(10_000_000))
        assertEquals("₹13,41,796.34", MyWorkViewModel.rupees(134_179_634))
    }

    @Test
    fun `a wage period reads as a month`() {
        assertEquals("July 2026", MyWorkViewModel.monthLabel("2026-07"))
        assertEquals("December 2025", MyWorkViewModel.monthLabel("2025-12"))
    }

    @Test
    fun `a malformed period falls back to itself rather than throwing`() {
        assertEquals("2026", MyWorkViewModel.monthLabel("2026"))
        assertEquals("2026-13", MyWorkViewModel.monthLabel("2026-13"))
        assertEquals("", MyWorkViewModel.monthLabel(""))
    }

    @Test
    fun `scores round to one decimal place`() {
        assertEquals("75.8", OversightViewModel.fmt1(75.84))
        assertEquals("94.6", OversightViewModel.fmt1(94.55))
        assertEquals("100.0", OversightViewModel.fmt1(100.0))
        assertEquals("0.0", OversightViewModel.fmt1(0.0))
    }
}
