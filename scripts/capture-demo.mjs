import { chromium } from "@playwright/test";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
try {
  await page.goto(
    process.env.SMOOTHFRAME_PREVIEW ??
      "http://127.0.0.1:4175/smoothframe-demo/",
  );
  await page.waitForFunction(
    () => document.querySelector("#algorithm")?.textContent === "Motion",
  );
  const box = await page.locator("#pointer-area").boundingBox();
  await page.mouse.move(box.x + box.width * 0.73, box.y + box.height * 0.35);
  await page.waitForTimeout(200);
  await page
    .locator("#pointer-area")
    .screenshot({ path: "docs/comparison.png", animations: "disabled" });
  await page.screenshot({
    path: process.argv[2] ?? "test-results/playground-desktop.png",
  });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.screenshot({ path: "test-results/playground-mobile.png" });
} finally {
  await browser.close();
}
