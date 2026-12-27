import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TEST_EMAIL = "quality.gate@example.com";
const TEST_PROFILE = {
  displayName: "quality",
  homeCenter: "Bowlero Glendale",
  handedness: "right",
  delivery: "one-handed",
  ballWeight: "15 lb",
  ballArsenal: "Storm Phaze II",
  ballArsenalCount: "1",
  bowlerStyle: "balanced",
  skillLevel: "league",
};

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const PUBLIC_VIEWS = [
  {
    id: "login-create",
    path: "/",
    heading: "Set up a local profile",
    landmark: "#login-screen",
    keyUi: "#login-form",
  },
  {
    id: "login-existing",
    path: "/",
    heading: "Open local profile",
    landmark: "#login-screen",
    keyUi: "#login-form",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Use an existing profile" }).click();
    },
  },
  {
    id: "index-html",
    path: "/index.html",
    heading: "Set up a local profile",
    landmark: "#login-screen",
    keyUi: "#login-form",
  },
];

const AUTH_VIEWS = [
  {
    id: "profile-setup",
    heading: "Set Up Your Profile",
    landmark: "#profile-screen",
    keyUi: "#profile-form",
    open: async (page) => {
      await createAccount(page);
    },
  },
  {
    id: "home",
    heading: "StrikeIQ Home",
    landmark: "#project-hub",
    keyUi: ".home-dashboard",
    open: async (page) => {
      await seedSession(page, { project: "hub" });
    },
  },
  {
    id: "lane-tracker",
    heading: "Lane Tracker",
    landmark: "#tool-workspace",
    keyUi: "#tool-content",
    open: async (page) => {
      await seedSession(page, { project: "shots" });
    },
  },
  {
    id: "ball-database",
    heading: "Ball Database",
    landmark: "#tool-workspace",
    keyUi: "#ball-list",
    open: async (page) => {
      await seedSession(page, { project: "balls" });
    },
  },
  {
    id: "friends",
    heading: "Friends",
    landmark: "#tool-workspace",
    keyUi: "#tool-content",
    open: async (page) => {
      await seedSession(page, { project: "chat" });
    },
  },
  {
    id: "scoring",
    heading: "Scoring",
    landmark: "#tool-workspace",
    keyUi: "#glory-bowls",
    open: async (page) => {
      await seedSession(page, { project: "spares" });
    },
  },
  {
    id: "upgrade",
    heading: "Unlock Pro Tools",
    landmark: "#tool-workspace",
    keyUi: ".paywall-panel",
    open: async (page) => {
      await seedSession(page, { project: "upgrade" });
    },
  },
  {
    id: "edit-profile",
    heading: "Set Up Your Profile",
    landmark: "#profile-screen",
    keyUi: "#profile-form",
    open: async (page) => {
      await seedSession(page, { project: "hub" });
      await page.locator("[data-edit-profile]").click();
      await expect(page.locator("#profile-screen")).toBeVisible();
    },
  },
  {
    id: "oil-patterns",
    heading: "Oil Patterns",
    landmark: "#pattern-workspace",
    keyUi: "#patterns",
    open: async (page) => {
      await seedSession(page, { project: "patterns" });
    },
  },
  {
    id: "add-pattern",
    heading: "Add Oil Pattern",
    landmark: "#tool-workspace",
    keyUi: "#custom-pattern-form",
    open: async (page) => {
      await seedSession(page, { project: "add-pattern" });
    },
  },
  {
    id: "sync-locked",
    heading: "Sync / Admin Tools Is A Pro Tool",
    landmark: "#tool-workspace",
    keyUi: ".paywall-locked",
    open: async (page) => {
      await seedSession(page, { project: "sync" });
    },
  },
  {
    id: "sync-pro",
    heading: "Sync / Admin Tools",
    landmark: "#tool-workspace",
    keyUi: "[data-project='patterns']",
    open: async (page) => {
      await seedSession(page, { project: "sync", subscriptionTier: "pro" });
    },
  },
];

function attachQualityListeners(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedSameOrigin = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    const baseOrigin = new URL(test.info().project.use.baseURL || "http://127.0.0.1:8765").origin;
    if (url.origin === baseOrigin && response.status() >= 400) {
      failedSameOrigin.push(`${response.status()} ${url.pathname}`);
    }
  });

  return { consoleErrors, pageErrors, failedSameOrigin };
}

async function writeSettings(page, settings) {
  await page.evaluate(async (payload) => {
    window.localStorage.clear();
    if (payload.accountEmail) {
      window.localStorage.setItem("strikeiq.accountEmail", payload.accountEmail);
    }
    if (payload.profile) {
      window.localStorage.setItem("strikeiq.profile", JSON.stringify(payload.profile));
    }
    window.localStorage.setItem("strikeiq.subscriptionTier", payload.subscriptionTier || "free");
    window.localStorage.setItem("strikeiq.appSettings", JSON.stringify(payload));
    await fetch("/api/app-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: payload }),
    });
  }, settings);
}

async function waitForInit(page) {
  await page.waitForFunction(() => {
    const screens = ["#login-screen", "#profile-screen", "#app-shell"]
      .map((selector) => document.querySelector(selector))
      .filter(Boolean);
    return screens.some((screen) => !screen.classList.contains("is-hidden"));
  });
  await page.waitForTimeout(750);
}

async function resetApp(page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await writeSettings(page, {
    accountEmail: "",
    profile: null,
    subscriptionTier: "free",
    ui: {},
  });
  const initialized = waitForInit(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await initialized;
  await expect(page.locator("#login-screen")).toBeVisible();
}

async function waitForAppReady(page) {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => document.readyState === "complete");
  await page.evaluate(async () => {
    const images = [...document.images].filter((image) => !image.closest(".is-hidden"));
    await Promise.all(
      images.map((image) => {
        if (image.complete) return Promise.resolve();
        return new Promise((resolve) => {
          const timer = window.setTimeout(resolve, 8000);
          image.addEventListener("load", () => {
            window.clearTimeout(timer);
            resolve();
          }, { once: true });
          image.addEventListener("error", () => {
            window.clearTimeout(timer);
            resolve();
          }, { once: true });
        });
      }),
    );
  });
}

async function createAccount(page) {
  await resetApp(page);
  await page.locator("#login-email").fill(TEST_EMAIL);
  await page.locator("#auth-submit").click();
  await expect(page.locator("#profile-screen")).toBeVisible();
}

async function seedSession(page, { project = "hub", subscriptionTier = "free" } = {}) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await writeSettings(page, {
    accountEmail: TEST_EMAIL,
    profile: TEST_PROFILE,
    subscriptionTier,
    ui: { project },
  });
  const initialized = waitForInit(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await initialized;
  await expect(page.locator("#app-shell")).toBeVisible();
}

async function assertNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    return {
      rootScroll: root.scrollWidth,
      rootClient: root.clientWidth,
      bodyScroll: body.scrollWidth,
      bodyClient: body.clientWidth,
    };
  });
  expect(overflow.rootScroll, "documentElement horizontal overflow").toBeLessThanOrEqual(overflow.rootClient + 1);
  expect(overflow.bodyScroll, "body horizontal overflow").toBeLessThanOrEqual(overflow.bodyClient + 1);
}

async function assertImagesAndAssets(page, failedSameOrigin) {
  const brokenImages = await page.evaluate(() =>
    [...document.images]
      .filter((image) => {
        const style = window.getComputedStyle(image);
        if (style.display === "none" || style.visibility === "hidden") return false;
        if (image.closest(".is-hidden")) return false;
        return !image.complete || image.naturalWidth === 0;
      })
      .map((image) => image.currentSrc || image.src),
  );
  expect(brokenImages, "broken images").toEqual([]);
  expect(failedSameOrigin, "failed same-origin asset requests").toEqual([]);
}

async function assertAxeClean(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const blocking = results.violations.filter((violation) =>
    ["serious", "critical"].includes(violation.impact),
  );
  expect(
    blocking,
    blocking
      .map((violation) => `${violation.id} (${violation.impact}): ${violation.help} -> ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`)
      .join("\n"),
  ).toEqual([]);
}

async function assertViewChrome(page, view) {
  await expect(page).toHaveTitle(/StrikeIQ/i);
  await expect(page.locator(view.landmark)).toBeVisible();
  await expect(page.getByRole("heading", { name: view.heading }).first()).toBeVisible();
  await expect(page.locator(view.keyUi).first()).toBeVisible();
  const mainCount = await page.evaluate(() =>
    [...document.querySelectorAll("main, [role='main']")].filter((node) => {
      const style = window.getComputedStyle(node);
      return style.display !== "none" && style.visibility !== "hidden" && !node.classList.contains("is-hidden") && !node.closest(".is-hidden");
    }).length,
  );
  expect(mainCount, "visible main landmark").toBeGreaterThan(0);
}

async function runQualityChecks(page, view, listeners) {
  if (view.prepare) {
    await view.prepare(page);
  }
  await waitForAppReady(page);
  await assertViewChrome(page, view);
  await assertNoHorizontalOverflow(page);
  await assertImagesAndAssets(page, listeners.failedSameOrigin);
  await assertAxeClean(page);
  expect(listeners.pageErrors, "uncaught page errors").toEqual([]);
  expect(listeners.consoleErrors, "console errors").toEqual([]);
}

test.describe("StrikeIQ web quality gate", () => {
  for (const view of PUBLIC_VIEWS) {
    test(`${view.id} is clean`, async ({ page }) => {
      const listeners = attachQualityListeners(page);
      await resetApp(page);
      if (view.path !== "/") {
        await page.goto(view.path, { waitUntil: "domcontentloaded" });
      }
      await runQualityChecks(page, view, listeners);
    });
  }

  for (const view of AUTH_VIEWS) {
    test(`${view.id} is clean`, async ({ page }) => {
      const listeners = attachQualityListeners(page);
      await view.open(page);
      await runQualityChecks(page, view, listeners);
    });
  }
});
