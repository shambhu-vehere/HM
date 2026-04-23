import { chromium } from "playwright";
import fs from "fs";
import path from "path";

const BASE_URL = process.env.BASE_URL || "http://localhost:8888";
const OUT_DIR = process.env.OUT_DIR || "i:/vcode/health-monitoring/screenshots";
// Hardcode default credentials used by backend users.json.
// (The environment may set USERNAME/PASSWORD to something else, causing login to fail.)
const USERNAME = "admin";
const PASSWORD = "1234";

const VIEWPORT = { width: 1280, height: 720 };

function filePathFor(name) {
  return path.join(OUT_DIR, `${name}.png`);
}

async function takeShot(page, name) {
  const outPath = filePathFor(name);
  await page.screenshot({ path: outPath, fullPage: false });
  return outPath;
}

async function waitForPath(page, route) {
  await page.waitForURL(`**${route}`, { timeout: 60000 });
}

async function waitForConfigTabReady(page, tabId) {
  // tabId: probe | message_transport | important_services | polling | audit | certificate
  switch (tabId) {
    case "probe":
      await page.getByText("Probe").first().waitFor({ timeout: 60000 }).catch(() => {});
      // grid/table area tends to appear; wait a bit
      break;
    case "message_transport":
      await page.getByText("Message Transport").first().waitFor({ timeout: 60000 }).catch(() => {});
      break;
    case "important_services":
      await page.getByText("Important Services").first().waitFor({ timeout: 60000 }).catch(() => {});
      break;
    case "polling":
      await page
        .getByRole("heading", { name: /Server polling/i })
        .waitFor({ timeout: 60000 });
      break;
    case "audit":
      await page
        .getByRole("heading", { name: /Audit Trail/i })
        .waitFor({ timeout: 60000 });
      break;
    case "certificate":
      // certificate tab includes download button
      await page.getByRole("button", { name: /Download certificate/i }).waitFor({ timeout: 60000 }).catch(() => {});
      break;
  }
  await page.waitForTimeout(500);
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);

  const created = [];

  // 1) /login
  await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#username", { timeout: 60000 });
  created.push({ name: "login_01", path: await takeShot(page, "login_01") });

  // Wait for ApiConfigContext to discover API base URL via /config
  // (login relies on apiBaseUrl including the correct api.prefix).
  await page
    .waitForResponse((resp) => {
      try {
        const url = resp.url();
        return url.endsWith("/config") || url.includes("/config");
      } catch {
        return false;
      }
    }, { timeout: 60000 })
    .catch(() => {});

  await page.fill("#username", USERNAME);
  await page.fill("#password", PASSWORD);
  await page.click('button[type="submit"]');

  await page.waitForURL("**/dashboard", { timeout: 60000 }).catch(async () => {
    // If login fails, UI typically shows an error message near the form.
    created.push({ name: "login_failed_01", path: await takeShot(page, "login_failed_01") });
    throw new Error("Login did not navigate to /dashboard.");
  });
  await page.waitForTimeout(800);
  created.push({ name: "dashboard_01", path: await takeShot(page, "dashboard_01") });

  // 2) Sidebar-driven routes (click menu items)
  const sidebarPages = [
    { name: "probe_stats_01", label: "Probe Statistics", route: "/table" },
    { name: "probe_file_count_01", label: "Probe File Count", route: "/file-count" },
    { name: "message_transport_01", label: "Message Transport", route: "/logstash-file-count" },
    { name: "services_01", label: "Important Services", route: "/services" },
    { name: "user_mgmt_01", label: "User Management", route: "/user-management" },
    { name: "audit_trail_01", label: "Audit Trail", route: "/audit-trail" },
  ];

  for (const p of sidebarPages) {
    await page.goto(`${BASE_URL}${p.route}`, { waitUntil: "domcontentloaded" });
    await waitForPath(page, p.route);
    await page.waitForTimeout(800);
    created.push({ name: p.name, path: await takeShot(page, p.name) });
  }

  // 3) /configuration tabs
  await page.getByRole("link", { name: "Configuration" }).click();
  await waitForPath(page, "/configuration");
  await page.waitForTimeout(800);

  // Default active tab is PROBE
  await waitForConfigTabReady(page, "probe");
  created.push({ name: "config_probe_01", path: await takeShot(page, "config_probe_01") });

  await page.getByRole("button", { name: "Message Transport" }).click();
  await waitForConfigTabReady(page, "message_transport");
  created.push({ name: "config_message_transport_01", path: await takeShot(page, "config_message_transport_01") });

  await page.getByRole("button", { name: "Important Services" }).click();
  await waitForConfigTabReady(page, "important_services");
  created.push({ name: "config_important_services_01", path: await takeShot(page, "config_important_services_01") });

  await page.getByRole("button", { name: "Server Polling" }).click();
  await waitForConfigTabReady(page, "polling");
  created.push({ name: "config_polling_01", path: await takeShot(page, "config_polling_01") });

  await page.getByRole("button", { name: "Audit Trail" }).click();
  await waitForConfigTabReady(page, "audit");
  created.push({ name: "config_audit_01", path: await takeShot(page, "config_audit_01") });

  await page.getByRole("button", { name: "Certificate" }).click();
  await waitForConfigTabReady(page, "certificate");
  created.push({ name: "config_certificate_01", path: await takeShot(page, "config_certificate_01") });

  await browser.close();

  console.log(JSON.stringify(created, null, 2));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

