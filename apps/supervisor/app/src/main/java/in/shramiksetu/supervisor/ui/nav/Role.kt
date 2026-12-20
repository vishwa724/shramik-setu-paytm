package `in`.shramiksetu.supervisor.ui.nav

/**
 * Who is signed in, and therefore what the app is.
 *
 * One app serves several very different people. A supervisor marks a gang at
 * a site gate; a worker checks what he is owed; a contractor looks at his own
 * compliance standing. They share a login and almost nothing else, so the role
 * decides the entire navigation graph rather than merely hiding a menu item.
 *
 * The server is the authority on permission — every endpoint scopes by the
 * principal in the token, and this enum cannot widen that. What it decides is
 * what to *show*, so a worker is never presented an action the API would
 * refuse.
 */
enum class Role(val wireName: String) {
    SUPERVISOR("SUPERVISOR"),
    WORKER("WORKER"),
    CONTRACTOR_ADMIN("CONTRACTOR_ADMIN"),
    EMPLOYER_ADMIN("EMPLOYER_ADMIN"),
    COMPLIANCE_MANAGER("COMPLIANCE_MANAGER"),

    /**
     * A signed-in role this build has no screens for — platform administration
     * and the ombudsman desk both live on the web console.
     *
     * Deliberately NOT an error. A role the app does not recognise must land
     * somewhere that explains itself, because the alternative is a blank screen
     * or a crash in front of whoever is holding the phone.
     */
    UNSUPPORTED("");

    companion object {
        fun fromWire(value: String?): Role =
            entries.firstOrNull { it.wireName.isNotEmpty() && it.wireName == value } ?: UNSUPPORTED
    }
}

/** Where each role lands after signing in. */
val Role.homeRoute: String
    get() = when (this) {
        Role.SUPERVISOR -> Routes.GANGS
        Role.WORKER -> Routes.MY_WORK
        // A contractor admin and an employer admin see the same thing on a
        // phone: their own sites and how they are scoring. The difference
        // between them is scope, and the server already enforces that.
        Role.CONTRACTOR_ADMIN, Role.EMPLOYER_ADMIN, Role.COMPLIANCE_MANAGER -> Routes.OVERSIGHT
        Role.UNSUPPORTED -> Routes.UNSUPPORTED
    }
