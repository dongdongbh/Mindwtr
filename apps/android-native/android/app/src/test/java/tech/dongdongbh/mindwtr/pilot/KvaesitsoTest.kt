package tech.dongdongbh.mindwtr.pilot

import org.junit.Assert.*
import org.junit.Test

class KvaesitsoTest {
  @Test fun onlyTheEnabledDefaultLauncherCanRead() {
    val home = "de.mm20.launcher2.release"
    assertFalse(canSearch(home, home, false))
    assertFalse(canSearch(null, home, true))
    assertFalse(canSearch("other", home, true))
    assertFalse(canSearch(home, "other", true))
    assertTrue(canSearch(home, home, true))
  }

  @Test fun queriesOnlySearchTitleTerms() {
    assertNull(launcherQuery("   "))
    assertNull(launcherQuery("..."))
    assertNull(launcherQuery("x".repeat(101)))
    assertEquals("title:Milk title:bread", launcherQuery("Milk & bread"))
    assertEquals("title:kind title:area", launcherQuery("kind:area"))
  }
}
