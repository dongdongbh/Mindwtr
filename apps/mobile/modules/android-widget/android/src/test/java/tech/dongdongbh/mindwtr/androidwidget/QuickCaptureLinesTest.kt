package tech.dongdongbh.mindwtr.androidwidget

import org.junit.Assert.assertEquals
import org.junit.Test

class QuickCaptureLinesTest {
  @Test
  fun aRetryOfTheRemainingLinesAddsTheWidgetListOnlyOnce() {
    val lines = QuickCaptureLines.split("@home Buy milk\nCall Alex\nAsk @homework club\nPay @\"home\" bill\nSee @Home, then rest", "@home")
    assertEquals(listOf("@home Buy milk", "@home Call Alex", "@home Ask @homework club", "Pay @\"home\" bill", "See @Home, then rest"), lines)
    for (saved in 1..3) assertEquals(lines.drop(saved), QuickCaptureLines.split(lines.drop(saved).joinToString("\n"), "@home"))
  }

  @Test
  fun aTokenAloneOnTheFirstLineBelongsToTheNextLine() {
    assertEquals(listOf("@home Buy milk"), QuickCaptureLines.split("@home \nBuy milk", "@home"))
    assertEquals(listOf("@home Buy milk", "@home Call Alex"), QuickCaptureLines.split("@home \r\n\r\nBuy milk\r\nCall Alex", "@home"))
    assertEquals(listOf("@home"), QuickCaptureLines.split("@home \n ", "@home"))
  }
}
