package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.*
import org.junit.Test
import tech.dongdongbh.mindwtr.pilot.core.AppSearchIndexNotFilled
import tech.dongdongbh.mindwtr.pilot.core.IndexRefill
import tech.dongdongbh.mindwtr.pilot.core.MindwtrAppSearchDoc
import tech.dongdongbh.mindwtr.pilot.core.lookThroughRebuild

class KvaesitsoTest {
  private val home = "de.mm20.launcher2.release"
  private val milk = MindwtrAppSearchDoc("task:1", "task", "Milk", null, null, null, "mindwtr:///task/1")
  private val untitled = MindwtrAppSearchDoc("task:1", "task", "", null, null, null, "mindwtr://open?task=1")
  private val requests = listOf(listOf("search"), listOf("root", "task:1"), listOf("refresh"))

  private fun assertNothingIsRead(allowed: Boolean) {
    for (path in requests) assertNull(launcherAnswer(allowed, false, path, "Milk", "task:1", "mindwtr") { _, _ -> throw AssertionError("The index was read for $path") })
  }

  @Test fun onlyTheEnabledDefaultLauncherCanRead() {
    assertTrue(canSearch(home, home, true, true))
    assertFalse(canSearch(null, home, true, true))
    assertFalse(canSearch(home, "other", true, true))
    assertFalse(canSearch(home, null, true, true))
  }

  @Test fun thePermissionIsForTheCertificateThatWasAllowed() {
    val installed = { certificate: String -> certificate == "installed" }
    assertTrue(isAllowed(true, "installed", installed))
    assertFalse(isAllowed(true, "another", installed))
    assertFalse(isAllowed(true, null, installed))
    assertFalse(isAllowed(false, "installed", installed))
  }

  @Test fun nothingIsReadWhileTheUserHasNotAllowedIt() = assertNothingIsRead(canSearch(home, home, false, true))

  @Test fun nothingIsReadByAnotherApp() {
    assertNothingIsRead(canSearch("other", home, true, true))
    assertNothingIsRead(canSearch("other", "other", true, true))
  }

  @Test fun nothingIsReadBelowAndroid12() = assertNothingIsRead(canSearch(home, home, true, false))

  @Test fun anEmptyIndexGivesNoResult() {
    for (path in requests) assertEquals(emptyList<MindwtrAppSearchDoc>(), launcherAnswer(true, false, path, "Milk", "task:1", "mindwtr") { _, _ -> emptyList() })
  }

  @Test fun eachRequestLooksUpItsOwnItem() {
    val asked = mutableListOf<Pair<String?, String?>>()
    for (path in requests) assertEquals(listOf(milk), launcherAnswer(true, false, path, "Milk", "task:1", "mindwtr") { title, id -> asked += title to id; listOf(milk) })
    assertEquals(listOf("title:Milk" to null, null to "task:1", null to "task:1"), asked)
  }

  @Test fun aFailedLookupIsNotAnEmptyAnswer() {
    val answers = requests.map { path -> launcherAnswer(true, false, path, "Milk", "task:1", "mindwtr") { _, _ -> throw IllegalStateException("AppSearch is away") } }
    assertEquals(listOf(null, listOf(untitled), null), answers)
  }

  @Test fun aSavedItemStaysWithoutItsTitleWhileTheIndexIsNotFilled() {
    val answers = requests.map { path -> launcherAnswer(true, false, path, "Milk", "task:1", "mindwtr") { _, _ -> throw AppSearchIndexNotFilled() } }
    assertEquals(listOf(null, listOf(untitled), listOf(untitled)), answers)
  }

  @Test fun whileAppLockIsOnOrUnknownTheIndexIsNotReadAndASavedItemHasNoTitle() {
    for (appLocked in listOf(true, null)) {
      val answers = requests.map { path ->
        launcherAnswer(true, appLocked, path, "Milk", "task:1", "mindwtr") { _, _ -> throw AssertionError("The index was read for $path") }
      }
      assertEquals(listOf(null, listOf(untitled), listOf(untitled)), answers)
    }
  }

  @Test fun theSetupMessageNamesWhatReallyStopsTheSearch() {
    assertEquals(R.string.kvaesitso_home_first, launcherSetupMessage(isHome = false, exposed = false, appLocked = true))
    assertEquals(R.string.kvaesitso_expose_first, launcherSetupMessage(isHome = true, exposed = false, appLocked = true))
    assertEquals(R.string.kvaesitso_app_lock_on, launcherSetupMessage(isHome = true, exposed = true, appLocked = true))
    for (appLocked in listOf(false, null)) assertNull(launcherSetupMessage(isHome = true, exposed = true, appLocked = appLocked))
  }

  @Test fun anUntitledItemOpensTheSameItem() {
    assertEquals("mindwtr://open?project=a%20b", untitledItem("project:a b", "mindwtr")?.deepLink)
    for (id in listOf("area:1", "task:", "task", "")) assertNull(untitledItem(id, "mindwtr"))
  }

  @Test fun aSavedItemIsFoundAgainAfterTheIndexIsRebuilt() {
    val looks = ArrayDeque(listOf(emptyList(), emptyList(), listOf(milk)))
    assertEquals(listOf(milk), lookThroughRebuild({ false }, { true }, {}) { looks.removeFirst() })
  }

  @Test fun onlyAnIndexThatWasCompleteForTheWholeLookCanSayThatAnItemIsGone() {
    fun look(vararg complete: Boolean): List<MindwtrAppSearchDoc> {
      val states = ArrayDeque(complete.toList())
      return lookThroughRebuild({ states.removeFirst() }, { false }, { throw AssertionError("Waited without a rebuild") }) { emptyList() }
    }
    assertEquals(emptyList<MindwtrAppSearchDoc>(), look(true, true))
    assertThrows(AppSearchIndexNotFilled::class.java) { look(false, true) }
    assertThrows(AppSearchIndexNotFilled::class.java) { look(true, false) }
  }

  @Test fun theIndexIsCompleteOnlyAfterItsOwnRefillStoredEverything() {
    var complete = true
    val refill = IndexRefill { complete = it }
    fun wipe() = refill.wipeStarts().also { refill.wipeEnds(it) }

    wipe()
    assertFalse(complete)
    refill.ends(refill.starts(), false)
    assertFalse(complete)
    refill.ends(refill.starts(), true)
    assertFalse(complete)

    wipe()
    val overtaken = refill.starts()
    val latest = refill.wipeStarts()
    refill.ends(overtaken, true)
    assertFalse(complete)
    refill.ends(refill.starts(), true)
    assertFalse(complete)

    refill.wipeEnds(latest)
    refill.ends(refill.starts(), true)
    assertTrue(complete)
    refill.ends(refill.starts(), false)
    assertTrue(complete)
  }

  @Test fun aRefreshWithoutAnIdIsNotAnEmptyAnswer() =
    assertNull(launcherAnswer(true, false, listOf("refresh"), null, null, "mindwtr") { _, _ -> throw AssertionError("The index was read") })

  @Test fun anUnknownRequestReadsNothing() {
    for (path in listOf(emptyList(), listOf("root"), listOf("search", "x"), listOf("other"))) {
      assertEquals(emptyList<MindwtrAppSearchDoc>(), launcherAnswer(true, false, path, "Milk", "task:1", "mindwtr") { _, _ -> throw AssertionError("The index was read for $path") })
    }
  }

  @Test fun queriesOnlySearchTitleTerms() {
    assertNull(launcherQuery("   "))
    assertNull(launcherQuery("..."))
    assertNull(launcherQuery("x".repeat(101)))
    assertEquals("title:Milk title:bread", launcherQuery("Milk & bread"))
    assertEquals("title:kind title:area", launcherQuery("kind:area"))
    assertEquals("title:हिन्दी", launcherQuery("हिन्दी"))
  }
}
